// Ende-zu-Ende: echtes SRT/RTMP-Signal rein, Umschalten, Ausgabe aufzeichnen und prüfen.
// Läuft komplett auf 127.0.0.1 mit eigenen Ports und eigenem Datenordner.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'));
const env = { ...process.env, STREAM_RELAY_DATA: dir, STREAM_RELAY_APP_CONFIG: path.join(dir, 'app.json'), STREAM_RELAY_BIND: '127.0.0.1', STREAM_RELAY_NO_OPEN: '1', STREAM_RELAY_LANG: 'de',
  STREAM_RELAY_PORT: '18787', STREAM_RELAY_RTMP: '11935', STREAM_RELAY_SRT: '18890', STREAM_RELAY_RTSP: '18555', STREAM_RELAY_API: '19998', STREAM_RELAY_NTFY: 'http://127.0.0.1:19990/' };
const pushes = [];
const ntfy = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { pushes.push(JSON.parse(b)); r.end('{}'); }); });
Object.assign(process.env, env);
const { FFMPEG, FFPROBE, OWN } = await import('../src/paths.mjs');
const base = 'http://127.0.0.1:18787', rec = path.join(dir, 'aufnahme.flv');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const status = async () => (await fetch(`${base}/api/status`)).json();
const act = async (name, data = {}, headers = {}) => {
  const r = await fetch(`${base}/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data) });
  return { code: r.status, body: await r.json() };
};
async function until(what, fn, ms = 40000) {
  const end = Date.now() + ms; let s;
  while (Date.now() < end) { try { s = await status(); if (fn(s)) return s; } catch { /* startet noch */ } await sleep(200); }
  throw new Error(`Zeit abgelaufen: ${what}\n${JSON.stringify(s, null, 1)?.slice(0, 4000)}`);
}
const kids = [];
const ff = (...args) => { const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true, stdio: ['pipe', 'ignore', 'inherit'] }); kids.push(p); return p; };
const phone = (url, format, codec = 'libx264', audio = true) => ff('-re', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', ...(audio ? ['-re', '-f', 'lavfi', '-i', 'sine=440:r=44100'] : []),
  '-pix_fmt', 'yuv420p', '-c:v', codec, '-preset', 'ultrafast', '-g', '30', '-b:v', '2M', ...(audio ? ['-c:a', 'aac'] : []), '-f', format, url);
const exited = (p) => new Promise((r) => (p.exitCode !== null ? r() : p.on('close', r)));

let app, log = '';
before(async () => {
  for (const [i, c] of ['red', 'blue'].entries()) {
    const r = spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', `color=${c}:s=1280x720:r=25,setparams=colorspace=${['bt709', 'smpte170m'][i]}:color_primaries=${['bt709', 'smpte170m'][i]}`, ...(i ? [] : ['-f', 'lavfi', '-i', 'sine=880']), '-t', '4', '-pix_fmt', 'yuv420p', path.join(OWN, `${c}.mp4`)]);
    assert.equal(r.status, 0, String(r.stderr));
  }
  await new Promise((r) => ntfy.listen(19990, '127.0.0.1', r));
  app = spawn(process.execPath, ['src/main.mjs'], { cwd: path.resolve(import.meta.dirname, '..'), env });
  app.stdout.on('data', (d) => { log += d; }); app.stderr.on('data', (d) => { log += d; });
});
after(async () => {
  ntfy.close(); kids.forEach((k) => k.kill()); app.kill(); await sleep(800);
  if (process.env.KEEP) console.log(log, dir); else fs.rmSync(dir, { recursive: true, force: true });
});

test('fremde Webseiten kommen nicht an die Steuerung', async () => {
  await until('Start', () => true);
  assert.equal((await act('skip', {}, { Origin: 'https://evil.example' })).code, 403);
  assert.equal((await fetch(`${base}/api/skip`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 403);
  assert.equal((await act('settings', { bitrate: 99999 })).code, 400);
  assert.equal((await act('settings', { ingestKey: 'aaaaaaaaaa' })).code, 400);
  assert.equal((await act('stream/start')).code, 400, 'ohne Login kein Start');
});

test('Clips -> SRT -> Clips -> RTMP (ohne Ton) -> Clips in einer ununterbrochenen Ausgabe', async () => {
  await until('Videos bereit', (s) => s.clips.list.filter((c) => c.ready).length === 2);
  const sink = ff('-y', '-listen', '1', '-i', 'rtmp://127.0.0.1:11999/app/ziel', '-c', 'copy', rec);
  await sleep(1000);
  assert.equal((await act('settings', { target: 'custom', customUrl: 'rtmp://127.0.0.1:11999/app/ziel', record: true, recordDir: path.join(dir, 'aufnahmen') })).code, 200);
  assert.equal((await act('stream/start')).code, 200);
  await until('Ausgabe live', (s) => s.output.state === 'live');
  await sleep(6000); // mindestens ein Clipwechsel

  const { connect } = await status();
  const bad = phone('srt://127.0.0.1:18890?streamid=publish:live/falsch', 'mpegts');
  await sleep(2500);
  assert.equal((await status()).phone.connected, false, 'falscher Schlüssel wird abgewiesen');
  assert.match((await status()).phone.rejected.text, /Stream-ID hat einen Tippfehler.*6 statt 12 Zeichen/);
  bad.kill();

  const srt = phone(`srt://127.0.0.1:18890?streamid=publish:${connect.path}`, 'mpegts');
  const on = await until('SRT auf Sendung', (s) => s.source.active === 'live' && s.phone.kbps > 0);
  assert.equal(on.phone.protocol, 'SRT');
  await sleep(4000);
  assert.ok((await fetch(`${base}/api/preview.jpg`)).ok, 'Vorschau');
  const live = await fetch(`${base}/api/live.mp4`), reader = live.body.getReader();
  assert.match(live.headers.get('x-codecs'), /^avc1\.[0-9a-f]{6},mp4a\.40\.2$/);
  let got = 0; while (got < 1e6) got += (await reader.read()).value.length;
  await reader.cancel();
  srt.kill();
  await until('zurück auf Clips', (s) => s.source.active === 'file', 8000);
  await sleep(3000);

  const rtmp = phone(`rtmp://127.0.0.1:11935/live/${connect.key}`, 'flv', 'libx264', false);
  assert.equal((await until('RTMP auf Sendung', (s) => s.source.active === 'live')).phone.protocol, 'RTMP');
  await sleep(3000);
  assert.equal((await act('mode', { mode: 'clips' })).body.source.active, 'file', 'Kamera ausblenden');
  await act('mode', { mode: 'auto' });
  await until('wieder Handy', (s) => s.source.active === 'live');
  await sleep(2000);
  rtmp.kill();
  await until('wieder Clips', (s) => s.source.active === 'file', 8000);
  await sleep(2000);
  const end = await status();
  assert.equal(end.output.reconnects, 0, 'Verbindung zum Ziel wurde nie getrennt');
  await act('stream/stop');
  await exited(sink);

  const j = JSON.parse(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'packet=codec_type,dts_time', '-of', 'json', rec], { maxBuffer: 1e8 }).stdout);
  for (const type of ['video', 'audio']) {
    const ts = j.packets.filter((p) => p.codec_type === type).map((p) => Number(p.dts_time));
    let gap = 0; ts.forEach((t, i) => { if (i) { assert.ok(t > ts[i - 1], `${type}: Zeitstempel laufen vorwärts`); gap = Math.max(gap, t - ts[i - 1]); } });
    console.log(`${type}: ${ts.length} Pakete, ${ts.at(-1).toFixed(1)} s, größte Lücke ${gap.toFixed(2)} s`);
    assert.ok(gap < 4, `${type}: Lücke ${gap}`);
  }
  // Wechselt die Formatkennung, setzen Browser und Twitch-Player bei jedem Clip neu an
  const { FlvParser, isConfig, isEos, VIDEO } = await import('../src/flv.mjs'), headers = new Set();
  const parser = new FlvParser((t) => { if (!isEos(t) && isConfig(t) && t.type === VIDEO) headers.add(t.data.toString('hex')); });
  parser.push(fs.readFileSync(rec));
  assert.equal(headers.size, 1, 'Clips und Handy haben dieselbe Formatkennung');
  const dec = spawnSync(FFMPEG, ['-v', 'error', '-i', rec, '-fps_mode', 'passthrough', '-enc_time_base', '1:1000', '-f', 'null', '-']);
  assert.equal(String(dec.stderr).trim(), '', 'Aufnahme ist fehlerfrei dekodierbar');

  const done = await until('Aufnahme fertig', (s) => !s.record.active && !s.record.converting && fs.readdirSync(path.join(dir, 'aufnahmen')).some((f) => f.endsWith('.mp4')));
  const files = fs.readdirSync(path.join(dir, 'aufnahmen'));
  assert.equal(files.length, 1, 'eine Datei, keine Reste'); assert.match(files[0], /^Stream Relay [\d -]+\.mp4$/);
  const mp4 = path.join(dir, 'aufnahmen', files[0]), len = Number(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).stdout);
  assert.ok(Math.abs(len - j.packets.reduce((m, p) => Math.max(m, Number(p.dts_time)), 0)) < 5, `Aufnahme ist vollständig (${len} s)`);
  assert.equal(String(spawnSync(FFMPEG, ['-v', 'error', '-i', mp4, '-fps_mode', 'passthrough', '-enc_time_base', '1:1000', '-f', 'null', '-']).stderr).trim(), '', 'MP4 ist fehlerfrei');
  if (end.output.startedAt && Date.now() - end.output.startedAt > 60e3) { assert.ok(done.report.phoneMs > 5000); assert.ok(done.report.hiddenMs > 0); }
  await act('settings', { record: false });
});

test('Ausgabe verbindet sich nach einem Abbruch selbst neu', async () => {
  const listen = () => ff('-y', '-listen', '1', '-i', 'rtmp://127.0.0.1:11999/app/ziel', '-c', 'copy', '-f', 'null', '-');
  const a = listen(); await sleep(800);
  await act('stream/start');
  await until('live', (s) => s.output.state === 'live');
  a.kill();
  await until('Abbruch erkannt', (s) => s.output.reconnects > 0);
  listen();
  await until('neu verbunden', (s) => s.output.state === 'live');
  await act('stream/stop');
});

test('schwaches Signal schaltet auf Clips, meldet per Push und kommt zurück', async () => {
  const sink = ff('-y', '-listen', '1', '-i', 'rtmp://127.0.0.1:11999/app/ziel', '-c', 'copy', '-f', 'null', '-'); await sleep(800);
  await act('settings', { push: true });
  assert.equal((await act('push/test')).code, 200);
  await act('stream/start');
  await until('live', (s) => s.output.state === 'live');
  const p = phone(`srt://127.0.0.1:18890?streamid=publish:${(await status()).connect.path}`, 'mpegts');
  await until('Handy im Bild', (s) => s.source.active === 'live');
  await sleep(7000); // Zustand muss sich setzen
  await act('settings', { minPhoneKbps: 5000 }); // das Testsignal liegt darunter
  const weak = await until('Clips trotz Signal', (s) => s.source.active === 'file' && s.phone.weak, 12000);
  assert.equal(weak.phone.connected, true);
  await sleep(6500);
  await act('settings', { minPhoneKbps: 500 });
  await until('Handy wieder im Bild', (s) => s.source.active === 'live', 15000);
  await sleep(6500);
  p.kill(); await act('stream/stop'); await act('settings', { push: false }); sink.kill();
  await until('Handy getrennt', (s) => !s.phone.connected);
  assert.deepEqual(pushes.map((x) => x.title).slice(-2), ['Signal zu schwach', 'Handybild ist auf Sendung']);
  assert.match(pushes[0].topic, /^stream-relay-[a-z0-9]{24}$/);
});

test('OBS als Ziel: Seite, Bild und Zähler', async () => {
  assert.equal((await act('settings', { target: 'obs' })).code, 200);
  assert.equal((await act('stream/start')).code, 400, 'live geht man in OBS');
  assert.match(await (await fetch(`${base}/obs`)).text(), /<video|createElement\('video'\)/);
  const r = await fetch(`${base}/api/live.mp4?obs=1`), reader = r.body.getReader();
  let got = 0; while (got < 2e5) got += (await reader.read()).value.length;
  assert.equal((await status()).obs.viewers, 1);
  await reader.cancel();
  await until('OBS getrennt', (s) => s.obs.viewers === 0);
  // Clips aus: OBS bekommt nichts, bis das Handy sendet, und danach wird die Verbindung beendet
  await act('settings', { clips: false });
  await until('Pausenbild', (s) => s.source.item?.id === 'standby');
  const r2 = await fetch(`${base}/api/live.mp4?obs=1`), rd = r2.body.getReader();
  assert.equal(r2.headers.get('x-hide'), '1');
  assert.match(r2.headers.get('x-page'), /^[0-9a-f]{10}$/);
  let bytes = 0, ended = false;
  const reading = (async () => { for (;;) { const { done, value } = await rd.read(); if (done) { ended = true; return; } bytes += value.length; } })();
  await sleep(3000);
  assert.ok(bytes < 3000, `ohne Handy kein Bild (${bytes} Bytes)`);
  const p = phone(`srt://127.0.0.1:18890?streamid=publish:${(await status()).connect.path}`, 'mpegts');
  await until('Handy im Bild', (s) => s.source.active === 'live');
  await sleep(3000);
  assert.ok(bytes > 2e5, 'mit Handy kommt Bild');
  p.kill();
  await until('Handy weg', (s) => s.source.active === 'file');
  await Promise.race([reading, sleep(2000)]);
  assert.equal(ended, true);
  await act('settings', { target: 'custom', clips: true });
  await until('Clips wieder an', (s) => s.source.item?.id !== 'standby');
});

test('Formatwechsel und neuer Schlüssel im Betrieb', async () => {
  assert.equal((await act('settings', { height: 720, bitrate: 3000 })).code, 200);
  await until('neu vorbereitet', (s) => s.clips.list.filter((c) => c.ready).length === 2 && !s.clips.busy);
  const old = (await status()).connect.key;
  await act('key/new');
  const s = await until('Empfang wieder da', (x) => !x.phone.serverError && x.connect.key !== old);
  const p = phone(`rtmp://127.0.0.1:11935/live/${s.connect.key}`, 'flv');
  await until('neuer Schlüssel geht', (x) => x.source.active === 'live');
  p.kill();
  await until('Clips', (x) => x.source.active === 'file');
});
