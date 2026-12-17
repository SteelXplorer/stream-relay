// Freiwillige Meldung des Twitch-Namens: nur nach Zustimmung, nur einmal je Konto, nur Name und Kanal. Ohne Internet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-share-'));
process.env.STREAM_RELAY_DATA = dir; process.env.STREAM_RELAY_LANG = 'de';
process.env.STREAM_RELAY_APP_CONFIG = path.join(dir, 'app.json');
const { Share } = await import('../src/share.mjs');
const { devWebhook, about } = await import('../src/config.mjs');

const URL_OK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123456789';
const user = { id: '42', login: 'beispiel_kanal', name: 'Bei*spiel_Kanal' };

test('Webhook nur mit gültiger Discord-Adresse, sonst wird nie gefragt', () => {
  assert.equal(devWebhook(), ''); assert.equal(about().share, false);
  fs.writeFileSync(process.env.STREAM_RELAY_APP_CONFIG, JSON.stringify({ devWebhook: 'https://example.com/api/webhooks/1/x' }));
  assert.equal(devWebhook(), '');
  fs.writeFileSync(process.env.STREAM_RELAY_APP_CONFIG, JSON.stringify({ devWebhook: URL_OK }));
  assert.equal(devWebhook(), URL_OK); assert.equal(about().share, true);
});

test('Ohne Zustimmung nichts, danach genau einmal je Konto, nur Name und Kanal', async () => {
  let allowed = false, status = 204;
  const sent = [];
  const share = new Share({ file: path.join(dir, 'geteilt.json'), url: () => URL_OK, allowed: () => allowed, send: async (url, o) => { sent.push({ url, body: JSON.parse(o.body) }); return { ok: status < 300, status }; } });
  assert.equal(await share.check(user), false); assert.equal(sent.length, 0, 'ohne Zustimmung wird nichts gesendet');
  allowed = true;
  assert.equal(await share.check(null), false, 'ohne Anmeldung nichts');
  status = 500;
  assert.equal(await share.check(user), false, 'Fehler beim Senden');
  status = 204;
  assert.equal(await share.check(user), true, 'neuer Versuch klappt');
  assert.equal(await share.check(user), false, 'nur einmal je Konto');
  assert.equal(sent.length, 2);
  const b = sent[1].body;
  assert.equal(sent[1].url, URL_OK);
  assert.deepEqual(Object.keys(b).sort(), ['allowed_mentions', 'content', 'username']);
  assert.deepEqual(b.allowed_mentions, { parse: [] }, 'niemand wird angepingt');
  assert.match(b.content, /\*\*Bei\\\*spiel\\_Kanal\*\* – https:\/\/www\.twitch\.tv\/beispiel_kanal$/);
  assert.ok(!JSON.stringify(b).includes('42'), 'keine Konto-ID');
  // Ein anderes Konto auf demselben PC wird nur nach Zustimmung ebenfalls gemeldet
  assert.equal(await share.check({ id: '7', login: 'zweiter', name: 'Zweiter' }), true);
});

test('Absturzbericht: fragt, sendet nur nach Ja oder bei „immer“, verwirft bei „nie“', async () => {
  const { Crashes } = await import('../src/share.mjs');
  let mode = 'ask';
  const sent = [];
  const c = new Crashes({ file: path.join(dir, 'absturz.json'), url: () => URL_OK, mode: () => mode, send: async (url, o) => { sent.push({ url, form: o.body }); return { ok: true, status: 204 }; } });
  assert.equal(c.status, null);
  c.save(new Error('kaputt\n    at irgendwo'), '9.9.9', 'Bericht ohne Namen');
  assert.equal(c.status.error, 'Error: kaputt');
  await c.start(); assert.equal(sent.length, 0, '„ask“ wartet auf die Antwort im Dashboard'); assert.ok(c.pending);
  assert.equal(await c.submit(), true); assert.equal(sent.length, 1); assert.equal(c.pending, null, 'nach dem Senden weg');
  const payload = JSON.parse(sent[0].form.get('payload_json'));
  assert.match(payload.content, /^Absturz in Stream Relay 9\.9\.9: `Error: kaputt`$/); assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.match(await sent[0].form.get('files[0]').text(), /Bericht ohne Namen/);
  c.save('wieder', '9.9.9', ''); mode = 'never'; await c.start(); assert.equal(c.pending, null); assert.equal(sent.length, 1, '„nie“ sendet nichts');
  c.save('nochmal', '9.9.9', ''); mode = 'always'; await c.start(); assert.equal(sent.length, 2); assert.equal(c.pending, null);
  const silent = new Crashes({ file: path.join(dir, 'absturz2.json'), url: () => '', send: async () => assert.fail('ohne Webhook nie senden') });
  silent.save('x', '1', ''); assert.equal(silent.pending, null); assert.equal(await silent.submit(), false);
});
