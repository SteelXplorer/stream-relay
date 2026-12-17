// Anmeldung, Token-Erneuerung und Clip-Download gegen ein nachgebautes Twitch (Verhalten laut Doku).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-twitch-'));
process.env.STREAM_RELAY_DATA = dir; process.env.STREAM_RELAY_LANG = 'de';
process.env.STREAM_RELAY_APP_CONFIG = path.join(dir, 'app.json');
const { FFMPEG } = await import('../src/paths.mjs');
const { settings } = await import('../src/config.mjs');
const { Twitch } = await import('../src/twitch.mjs');
const { Library } = await import('../src/clips.mjs');
const { recent } = await import('../src/log.mjs');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const mp4 = path.join(dir, 'quelle.mp4');
spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'testsrc=s=320x240:r=25:d=1', '-pix_fmt', 'yuv420p', mp4]);
const CLIPS = Array.from({ length: 12 }, (_, i) => ({ id: `Clip-${i}_x`, title: `Clip ${i}`, creator_name: 'Fan', view_count: 100 - i, duration: 1 }));

const fake = { polls: 0, refreshes: 0, valid: 'zugang-eins', refresh: 'erneuern-eins', dead: false, batches: [] };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(url), b = o.body, at = u.hostname + u.pathname;
  if (at === 'id.twitch.tv/oauth2/device') return json({ device_code: 'dc', user_code: 'ABCD1234', verification_uri: 'https://www.twitch.tv/activate?device-code=ABCD1234', expires_in: 1800, interval: 0.02 });
  if (at === 'id.twitch.tv/oauth2/token') {
    assert.equal(b.get('client_secret'), null);
    if (b.get('grant_type') === 'refresh_token') {
      fake.refreshes++;
      if (fake.dead || b.get('refresh_token') !== fake.refresh) return json({ status: 400, message: 'Invalid refresh token' }, 400);
      fake.valid = `zugang-neu-${fake.refreshes}`; fake.refresh = `erneuern-neu-${fake.refreshes}`;
    } else if (++fake.polls < 3) return json({ status: 400, message: 'authorization_pending' }, 400);
    return json({ access_token: fake.valid, refresh_token: fake.refresh, expires_in: 14400 });
  }
  if (u.hostname === 'ingest.twitch.tv') return json({ ingests: [{ url_template_secure: 'rtmps://euc10.contribute.live-video.net/app/{stream_key}' }] });
  if (u.hostname === 'cdn.test') return new Response(fs.readFileSync(mp4));
  assert.equal(u.hostname, 'api.twitch.tv');
  if (o.headers.Authorization !== `Bearer ${fake.valid}`) return json({ message: 'Invalid OAuth token' }, 401);
  if (u.pathname === '/helix/users') return json({ data: [{ id: '42', login: 'tester', display_name: 'Tester' }] });
  if (u.pathname === '/helix/streams') return json({ data: [] });
  if (u.pathname === '/helix/streams/key') return json({ data: [{ stream_key: 'live_42_geheim' }] });
  if (u.pathname === '/helix/clips') return json({ data: CLIPS, pagination: {} });
  if (u.pathname === '/helix/clips/downloads') {
    const ids = u.searchParams.getAll('clip_id'); fake.batches.push(ids.length);
    return json({ data: ids.map((id) => ({ clip_id: id, landscape_download_url: id === 'Clip-3_x' ? null : 'https://cdn.test/a.mp4', portrait_download_url: null })) });
  }
  throw new Error(`Unerwartete Adresse ${url}`);
};

test('Anmeldung, einmalige Erneuerung, Clips, Ablauf', async () => {
  fs.writeFileSync(process.env.STREAM_RELAY_APP_CONFIG, JSON.stringify({ twitchClientId: 'abcdefghijklmnopqrstuvwxyz1234' }));
  let done; const loggedIn = new Promise((r) => { done = r; });
  const tw = new Twitch({ onLogin: done });
  await tw.login();
  assert.equal(tw.status.pending.code, 'ABCD1234');
  await loggedIn;
  assert.equal(tw.user.name, 'Tester');
  assert.equal(await tw.ingestUrl(true), 'rtmps://euc10.contribute.live-video.net/app/live_42_geheim?bandwidthtest=true');

  fake.valid = 'abgelaufen'; // fünf Anfragen gleichzeitig dürfen nur EINE Erneuerung auslösen
  await Promise.all(Array.from({ length: 5 }, () => tw.api('users')));
  assert.equal(fake.refreshes, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'twitch.json'))).refresh, fake.refresh);

  settings.height = 720;
  const lib = new Library(tw, () => {});
  await lib.sync();
  assert.deepEqual(fake.batches, [10, 2]);
  assert.equal(lib.list.filter((c) => c.ready).length, 11, 'nicht ladbarer Clip wird übersprungen');
  const round = new Set(Array.from({ length: 11 }, () => lib.next().id));
  assert.equal(round.size, 11, 'keine Wiederholung innerhalb einer Runde');
  lib.setExcluded('Clip-0_x', true);
  assert.ok(!Array.from({ length: 30 }, () => lib.next().id).includes('Clip-0_x'));

  fake.valid = 'x'; fake.dead = true;
  await assert.rejects(tw.api('users'), /neu anmelden/);
  assert.equal(tw.user, null);
  assert.ok(!JSON.stringify(recent()).match(/geheim|zugang-|erneuern-/), 'keine Geheimnisse im Protokoll');
});
