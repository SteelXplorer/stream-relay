// Zustand und Momente: Warnregeln, Messungen, OBS-Anmeldung, Hype im Chat, Bericht, Speichern eines Moments. Ohne Internet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-health-'));
Object.assign(process.env, { STREAM_RELAY_DATA: dir, STREAM_RELAY_LANG: 'de', STREAM_RELAY_APP_CONFIG: path.join(dir, 'app.json') });
const { settings } = await import('../src/config.mjs');
const { CpuMeter, gpuColumns, gpuLoad, Health, NetMeter, ObsWatch } = await import('../src/health.mjs');
const { Hype, Moments, weight, makeShort } = await import('../src/moments.mjs');
const { Reports } = await import('../src/report.mjs');
const { Chat } = await import('../src/chat.mjs');
const { FFMPEG, FFPROBE } = await import('../src/paths.mjs');
const { FlvParser, isConfig } = await import('../src/flv.mjs');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('Prozessor: Auslastung aus den Zeiten der Kerne', () => {
  const m = new CpuMeter(), cpu = (busy, idle) => [{ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } }];
  assert.equal(m.read(cpu(100, 900)), null, 'erster Aufruf hat keinen Vergleich');
  assert.equal(m.read(cpu(400, 1000)), 75);
});

test('Grafikkarte: Summe je Karte, die stärkste zählt', () => {
  const head = '"(PDH-CSV 4.0)","\\\\PC\\GPU Engine(pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_2_luid_0x0_0x1_phys_0_eng_0_engtype_3D)\\Utilization Percentage",'
    + '"\\\\PC\\GPU Engine(pid_3_luid_0x0_0x2_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_1_luid_0x0_0x1_phys_0_eng_5_engtype_VideoEncode)\\Utilization Percentage"';
  const cols = gpuColumns(head);
  assert.deepEqual(gpuLoad(cols, '"12/17/2026 13:00:00.000","30.5","40.1","20.0","12.4"'), { gpu: 71, enc: 12 });
  assert.deepEqual(gpuLoad(cols, '"x","80","70"," ","5"'), { gpu: 100, enc: 5 }, 'nie über 100, leere Werte zählen nicht');
});

test('Netzwerk: Laufzeit als Median, Verlust über die letzte Minute', async () => {
  const times = [20, 30, null, 25, null, 22];
  let i = 0;
  const m = new NetMeter({ lookup: async () => '1.2.3.4', connect: async () => { const v = times[i++]; if (v === null) throw new Error('weg'); return v; } });
  for (let k = 0; k < times.length; k++) await m.measure('ingest.example', 443, k * 5000);
  assert.equal(m.rtt, 25); assert.equal(m.loss, 33);
  await m.measure('anderer.example', 443, 40e3);
  assert.equal(m.loss, null, 'neuer Server: Verlauf beginnt neu');
});

// Nachgebauter WebSocket-Server von OBS
function fakeObs({ password = '', stats }) {
  const sent = [];
  const socket = () => {
    const ws = { send: (d) => { const m = JSON.parse(d); sent.push(m); setImmediate(() => answer(ws, m)); }, close: () => {} };
    setImmediate(() => ws.onmessage({ data: JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1, ...(password && { authentication: { challenge: 'abc', salt: 'xyz' } }) } }) }));
    return ws;
  };
  const sha = (s) => crypto.createHash('sha256').update(s).digest('base64');
  function answer(ws, m) {
    if (m.op === 1) {
      if (password && m.d.authentication !== sha(sha(password + 'xyz') + 'abc')) return ws.onclose({ code: 4009 });
      return ws.onmessage({ data: JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }) });
    }
    if (m.op === 6) ws.onmessage({ data: JSON.stringify({ op: 7, d: { requestType: m.d.requestType, requestId: m.d.requestId, requestStatus: { result: true, code: 100 }, responseData: stats()[m.d.requestType] } }) });
  }
  return { socket, sent };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

test('OBS: Anmeldung mit Passwort, verlorene Bilder über 30 Sekunden', async () => {
  let n = 0;
  const stats = () => ({
    GetStats: { activeFps: 60, cpuUsage: 12, renderTotalFrames: 1000 + n * 120, renderSkippedFrames: n * 3, outputTotalFrames: 1000 + n * 120, outputSkippedFrames: 0 },
    GetStreamStatus: { outputActive: true, outputTotalFrames: 500 + n * 120, outputSkippedFrames: n * 6, outputBytes: n * 1250000, outputCongestion: 0.1, outputDuration: 60000 + n * 2000, outputReconnecting: false },
  });
  Object.assign(settings, { obsWatch: true, obsPort: 4455, obsPassword: 'geheim' });
  const fake = fakeObs({ password: 'geheim', stats }), w = new ObsWatch({ socket: fake.socket });
  w.check(0); await tick();
  assert.equal(w.state, 'on'); assert.equal(w.version, '5.5.0');
  for (n = 0; n <= 5; n++) { w.check(n * 2000); await tick(); }
  assert.equal(w.stats.drop, 5, '6 von 120 Bildern je Schritt');
  assert.equal(w.stats.render, 2.5); assert.equal(w.stats.encode, 0);
  assert.equal(w.stats.kbps, 5000); assert.equal(w.stats.fps, 60); assert.ok(w.stats.streaming);
  assert.deepEqual(w.status.stream, { on: true, reconnecting: false, duration: w.stats.duration, kbps: 5000 }, 'Sendestatus für den Live-Bereich');
  assert.ok(w.stats.duration >= 60000);

  settings.obsPassword = 'falsch';
  const w2 = new ObsWatch({ socket: fakeObs({ password: 'geheim', stats }).socket });
  w2.check(0); await tick();
  assert.equal(w2.state, 'error'); assert.match(w2.error, /Passwort/);
  settings.obsPassword = '';
  const w3 = new ObsWatch({ socket: fakeObs({ password: 'geheim', stats }).socket });
  w3.check(0); await tick();
  assert.match(w3.error, /verlangt ein Passwort/);
  settings.obsWatch = false; w.check(99e3);
  assert.equal(w.state, 'off');
});

test('Warnungen: erst nach der Haltezeit, zurück erst mit Abstand, Push nur einmal', () => {
  const pushes = [], sample = { cpu: 50 };
  const cpu = { read: () => sample.cpu }, gpu = { set() {}, gpu: null, enc: null, available: true }, net = { rtt: 30, loss: 0, measure() {}, reset() {} };
  const obs = { check() {}, stats: null, lost: false, status: {} };
  let air = true;
  const h = new Health({ onAir: () => air, outKbps: () => 5000, backlog: () => 0, phoneKbps: () => null, viewers: () => 3, twitchOff: () => false, target: () => ({ host: 'x', port: 443 }) },
    { cpu, gpu, net, obs, send: (...a) => pushes.push(a) });
  const run = (from, to, cpuVal) => { sample.cpu = cpuVal; for (let t = from; t <= to; t += 2000) h.step(t); };
  run(0, 10e3, 95);
  run(12e3, 18e3, 95);
  assert.deepEqual(h.alerts.map((a) => a.id), [], '18 s reichen nicht');
  run(20e3, 34e3, 95);
  assert.deepEqual(h.alerts.map((a) => a.id), ['cpu']);
  assert.equal(pushes.length, 1); assert.match(pushes[0][0], /Prozessor/);
  run(36e3, 50e3, 85);
  assert.deepEqual(h.alerts.map((a) => a.id), ['cpu'], '85 % ist noch nicht entspannt');
  run(52e3, 56e3, 60);
  assert.deepEqual(h.alerts.map((a) => a.id), ['cpu'], 'erst nach 6 s ruhig');
  run(58e3, 62e3, 60);
  assert.deepEqual(h.alerts, []);
  run(64e3, 100e3, 99);
  assert.deepEqual(h.alerts.map((a) => a.id), ['cpu']);
  assert.equal(pushes.length, 1, 'innerhalb von 10 Minuten keine zweite Nachricht');
  air = false; h.step(102e3);
  assert.deepEqual(h.alerts, [], 'nach dem Stream keine Warnungen');
  assert.ok(h.history.length > 40 && h.history.at(-1).out === 5000);
  assert.equal(h.since(98e3).length, 1, "nur der Punkt bei 100 s");
  air = false; h.step(200e3);
  assert.equal(h.current, null, 'ohne Stream und ohne Dashboard wird nicht gemessen');
  h.watch(300e3); h.step(301e3);
  assert.ok(h.current, 'Dashboard schaut zu');
});

test('Bericht: Verlauf je Minute und Warnungen mit Dauer', () => {
  const r = new Reports(path.join(dir, 'berichte.json'));
  const base = { running: true, view: 'live', phone: { kbps: 3000 }, viewers: 2, reconnects: 0 };
  for (let s = 0; s <= 150; s++) r.tick({ ...base, health: { out: 6000, phone: 3000, rtt: 20 + (s % 2) * 10, cpu: s < 60 ? 40 : 70, gpu: null, ram: 50, obsDrop: null }, alerts: s >= 70 && s < 100 ? ['cpu'] : [] }, s * 1000);
  r.tick({ running: false }, 151e3);
  const last = r.last;
  assert.equal(last.minutes.length, 3);
  assert.deepEqual(last.minutes[0], { m: 0, out: 6000, phone: 3000, rtt: 25, cpu: 40, gpu: null, ram: 50, drop: null });
  assert.equal(last.minutes[1].cpu, 70);
  assert.deepEqual(last.alerts, [{ id: 'cpu', at: 70e3, ms: 29e3 }]);
});

const say = (text, who, more = {}) => ({ broadcaster_user_id: '1', chatter_user_id: who, chatter_user_name: `n${who}`, message_id: `${who}-${Math.random()}`, message: { text, fragments: [] }, badges: [], ...more });

test('Hype: ein Ansturm im Chat zählt, gleichmäßiges Plaudern nicht', () => {
  assert.equal(weight(say('hallo', '2')), 0); assert.equal(weight(say('KEKW', '2')), 2); assert.equal(weight(say('!clip', '2')), 3); assert.equal(weight(say('clip it', '2')), 3);
  const h = new Hype();
  let now = 0;
  // Fünf Minuten lang alle 4 Sekunden eine Nachricht
  for (; now < 300e3; now += 4000) assert.equal(h.push(say('na', String(now % 5)), now, 'mid'), 0);
  // Plötzlich lachen viele Leute gleichzeitig
  let hit = 0;
  for (let i = 0; i < 12 && !hit; i++) { now += 500; hit = h.push(say('KEKW', String(10 + i)), now, 'mid'); }
  assert.ok(hit >= 8, `Ansturm erkannt (${hit})`);
  // Danach 90 Sekunden Pause, auch wenn es weitergeht
  for (let i = 0; i < 20; i++) { now += 300; assert.equal(h.push(say('LUL', String(30 + i)), now, 'mid'), 0); }
  // Viele normale Nachrichten auf einmal, etwa Begrüßungen nach einem Raid, sind kein Moment
  const h4 = new Hype();
  for (let i = 0; i < 60; i++) assert.equal(h4.push(say('hallo zusammen', String(i)), 400e3 + i * 150, 'high'), 0);
  // Eine einzelne Person, die spammt, ist kein Hype
  const h2 = new Hype();
  for (let i = 0; i < 40; i++) assert.equal(h2.push(say('KEKW', '7'), 100e3 + i * 200, 'high'), 0);
  // Ausgeschaltet
  const h3 = new Hype();
  for (let i = 0; i < 40; i++) assert.equal(h3.push(say('KEKW', String(i)), i * 100, 'off'), 0);
});

test('Chat: !clip nur bei eingeschalteten Momenten, jede Nachricht wird gezählt', async () => {
  const sent = [], seen = [];
  const twitch = { user: { id: '1', name: 'Ich' }, can: () => true, api: async (p, q, body) => { if (p === 'chat/messages') sent.push(body.message); return {}; } };
  let ws;
  const chat = new Chat({ twitch, onMessage: (e) => seen.push(e.message.text), run: async (cmd) => `ok ${cmd}`, socket: () => (ws = { close() {} }) });
  Object.assign(settings, { chat: false, moments: true, chatMods: true });
  chat.check();
  await ws.onmessage({ data: JSON.stringify({ metadata: { message_type: 'session_welcome' }, payload: { session: { id: 's', keepalive_timeout_seconds: 10 } } }) });
  assert.equal(chat.state, 'on', 'Momente allein reichen zum Mitlesen');
  const note = (e) => ws.onmessage({ data: JSON.stringify({ metadata: { message_type: 'notification', message_id: e.message_id }, payload: { event: e } }) });
  await note(say('!clip', '9', { badges: [{ set_id: 'moderator' }] }));
  await note(say('!clips', '9', { badges: [{ set_id: 'moderator' }] }));
  await note(say('!clip', '8'));
  assert.deepEqual(sent, ['ok clip'], 'Steuerbefehle sind aus, Zuschauer dürfen nicht clippen');
  assert.deepEqual(seen, ['!clip', '!clips', '!clip']);
  settings.moments = false;
});

test('Moment: die letzten Sekunden als MP4, danach als Short im Hochformat', { timeout: 120e3 }, async () => {
  // Testbild im Sendeformat, das der Mixer weitergeben würde
  const src = path.join(dir, 'quelle.flv');
  const r = spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-f', 'lavfi', '-i', 'sine=440', '-t', '50', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'flv', src]);
  assert.equal(r.status, 0, String(r.stderr));
  const mixer = new EventEmitter(); mixer.config = {};
  const tags = []; new FlvParser((x) => { if (isConfig(x)) mixer.config[x.type] = x; else tags.push(x); }).push(fs.readFileSync(src));
  Object.assign(settings, { moments: true, shortAuto: false, shortLayout: 'blur' });
  const clips = [];
  const m = new Moments({ mixer, file: path.join(dir, 'momente.json'), dir: () => path.join(dir, 'Momente'), clip: async (x) => { clips.push(x.id); return { url: 'https://clips.twitch.tv/Test' }; } });
  assert.throws(() => m.capture('button'), /nicht gesendet/);
  m.setOnAir(true);
  // 45 s Stream laufen lassen, dann Moment; die letzten 5 s kommen erst danach
  for (const x of tags.filter((y) => y.ts <= 45000)) mixer.emit('tag', x, x.ts);
  const entry = m.capture('chat', { by: 'Mod' });
  assert.throws(() => m.capture('button'), /gerade erst/);
  for (const x of tags.filter((y) => y.ts > 45000)) mixer.emit('tag', x, x.ts);
  assert.equal((await m.twitchClip(entry.id))?.url, 'https://clips.twitch.tv/Test');
  m.setOnAir(false); // Stream endet vor Ablauf der 10 s: Moment wird sofort fertig
  for (let i = 0; i < 100 && entry.state === 'saving'; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(entry.state, 'ready', entry.error);
  assert.equal(entry.clipUrl, 'https://clips.twitch.tv/Test');
  const dur = (f) => Number(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).stdout);
  const len = dur(m.path(entry.id, 'video'));
  assert.ok(len >= 32 && len <= 36, `30 s davor und 5 s danach (${len})`);
  m.short(entry.id);
  for (let i = 0; i < 600 && entry.shortState !== ''; i++) await new Promise((ok) => setTimeout(ok, 100));
  const size = spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', m.path(entry.id, 'short')]).stdout.toString().trim().split('\n')[0];
  assert.equal(size, '1080,1920');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'momente.json'), 'utf8'));
  assert.equal(saved[0].reason, 'chat'); assert.equal(saved[0].by, 'Mod'); assert.ok(!('shortState' in saved[0]));
  m.remove(entry.id);
  assert.equal(m.list.length, 0);
  assert.ok(fs.existsSync(path.join(dir, 'Momente')), 'Videos bleiben im Ordner');
  await assert.rejects(makeShort(path.join(dir, 'gibtsnicht.mp4'), path.join(dir, 'x.mp4')));
});
