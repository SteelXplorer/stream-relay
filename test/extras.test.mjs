// Übersetzung, Chat-Steuerung, Bericht, Problembericht, Pausenbild, Titel ändern. Ohne Internet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { keyOf, literals } from './texte.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-extras-')), root = path.resolve(import.meta.dirname, '..');
Object.assign(process.env, { STREAM_RELAY_DATA: dir, STREAM_RELAY_LANG: 'de', STREAM_RELAY_APP_CONFIG: path.join(dir, 'app.json') });
const { settings } = await import('../src/config.mjs');
const { localize, mapHtml } = await import('../src/i18n.mjs');
const { default: EN } = await import('../src/en.mjs');
const { Chat, readCommand } = await import('../src/chat.mjs');
const { Reports } = await import('../src/report.mjs');
const { anonymize } = await import('../src/problem.mjs');
const { Twitch } = await import('../src/twitch.mjs');
const { Library } = await import('../src/clips.mjs');
const { FFMPEG, FFPROBE } = await import('../src/paths.mjs');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const page = read('public/index.html');
const scripts = [['public/index.html', page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>'))],
  ...fs.readdirSync(path.join(root, 'src')).filter((f) => !['en.mjs', 'i18n.mjs'].includes(f)).map((f) => [`src/${f}`, read(`src/${f}`)]),
  ...['scripts/launch.mjs', 'scripts/setup.mjs'].map((f) => [f, read(f)])];

test('Übersetzung: jeder Text hat eine englische Fassung, keine ist überflüssig', () => {
  const keys = new Set();
  mapHtml(page.slice(page.indexOf('<body'), page.indexOf('<script>')), (k) => { keys.add(k); return k; });
  for (const [, src] of scripts) for (const l of literals(src)) if (l.tagged) keys.add(keyOf(l.raw));
  assert.ok(keys.size > 500);
  assert.deepEqual([...keys].filter((k) => !Object.hasOwn(EN, k)), [], 'fehlt in src/en.mjs');
  assert.deepEqual(Object.keys(EN).filter((k) => !keys.has(k)), [], 'überflüssig in src/en.mjs');
  const parts = (s) => (s.match(/\{\d+\}|<\/?[a-z]+[^>]*>/g) ?? []).sort().join();
  for (const [de, en] of Object.entries(EN)) assert.equal(parts(en), parts(de), `Platzhalter und Links: ${de}`);
});

test('Übersetzung: keine Variable verdeckt die Übersetzungsfunktion', () => {
  for (const [file, src] of scripts) {
    const tag = file.endsWith('html') ? 't' : /import \{[^}]*\b(tr?)\b[^}]*\} from '[^']*i18n\.mjs'/.exec(src)?.[1];
    if (!tag) continue;
    const code = src.replace(/^import .*$/gm, '').replace(/^const t = \(parts.*$/m, '');
    const hit = new RegExp(`(?:const|let|var)\\s+(?:\\[|\\{)?\\s*${tag}\\b|\\b${tag}\\s*=>|\\(\\s*(?:[^()\`]*,\\s*)?${tag}\\s*(?:,[^()\`]*)?\\)\\s*(?:=>|\\{)`).exec(code);
    assert.equal(hit?.[0], undefined, file);
  }
});

test('Seite auf Englisch', () => {
  settings.language = 'en';
  const en = localize(page);
  assert.match(en, /<html lang="en">/); assert.match(en, />Go live</); assert.match(en, /DICT = \{"/);
  assert.equal(en.match(/<(button|a|input|dialog|section)\b/g).length, page.match(/<(button|a|input|dialog|section)\b/g).length, 'Aufbau unverändert');
  settings.language = 'auto';
  assert.match(localize(page), /<html lang="de">/);
});

const say = (text, more = {}) => ({ broadcaster_user_id: '1', chatter_user_id: '9', chatter_user_name: 'Wer', message_id: 'm', message: { text }, badges: [], ...more });
const mod = { badges: [{ set_id: 'moderator', id: '1' }] };
test('Chat: nur Streamer und Mods dürfen steuern', () => {
  assert.equal(readCommand(say('!clips', { chatter_user_id: '1' }), '1', false), 'clips');
  assert.equal(readCommand(say('!Kamera ', mod), '1', true), 'camera');
  assert.equal(readCommand(say('!clips', mod), '1', false), null, 'Mods ausgeschaltet');
  assert.equal(readCommand(say('!clips'), '1', true), null, 'Zuschauer');
  assert.equal(readCommand(say('!clips', { badges: [{ set_id: 'vip' }, { set_id: 'subscriber' }] }), '1', true), null);
  assert.equal(readCommand(say('!clips', { ...mod, source_broadcaster_user_id: '2' }), '1', true), null, 'Mod eines anderen Kanals');
  assert.equal(readCommand(say('!clips', { ...mod, broadcaster_user_id: '2' }), '1', true), null);
  for (const x of ['clips', '!clips bitte', '!constructor', '!toString', '', '!unbekannt']) assert.equal(readCommand(say(x, mod), '1', true), null, x);
});

test('Chat: Befehle für alle und eigene Textbefehle', () => {
  const texts = [{ cmd: 'discord', text: 'discord.gg/xyz' }];
  for (const [x, want] of [['!uptime', 'uptime'], ['!Bitrate', 'bitrate'], ['!clipliste', 'cliplist'], ['!akku', 'battery'], ['!wo', 'where'], ['!discord', 'text:discord']]) assert.equal(readCommand(say(x), '1', false, texts), want, x);
  assert.equal(readCommand(say('!discord'), '1', false, []), null, 'ohne eingetragenen Befehl nichts');
  assert.equal(readCommand(say('!uptime', { source_broadcaster_user_id: '2' }), '1', false, texts), null, 'gemeinsamer Chat: fremder Kanal');
  assert.equal(readCommand(say('!stop'), '1', false, texts), null, 'Steuerung bleibt beim Streamer');
});

test('Eigene Textbefehle: Prüfung beim Speichern', async () => {
  const { updateSettings } = await import('../src/config.mjs');
  updateSettings({ chatTexts: [{ cmd: '!Discord', text: '  discord.gg/xyz ' }] });
  assert.deepEqual(settings.chatTexts, [{ cmd: 'discord', text: 'discord.gg/xyz' }]);
  for (const bad of [[{ cmd: 'a', text: 'x' }], [{ cmd: 'ok', text: '' }], [{ cmd: 'ok', text: 'x' }, { cmd: 'OK', text: 'y' }], [{ cmd: 'ok', text: 'a\u0007' }], Array.from({ length: 21 }, (_, i) => ({ cmd: `c${i}x`, text: 'x' }))]) {
    assert.throws(() => updateSettings({ chatTexts: bad }));
  }
  updateSettings({ chatTexts: [] });
});

test('Chat: Befehle für alle höchstens alle 30 Sekunden', async () => {
  const sockets = [], calls = [], ran = [], tick = () => new Promise((r) => setImmediate(r));
  const twitch = { user: { id: '1', name: 'Ich' }, can: () => true, api: async (p, q, body) => { calls.push([p, body]); return {}; } };
  const chat = new Chat({ twitch, run: async (c) => { ran.push(c); return c === 'battery' ? null : `ok ${c}`; }, socket: (url) => { const s = { url, close() { s.closed = true; } }; sockets.push(s); return s; } });
  const send = async (type, payload) => { await sockets[0].onmessage({ data: JSON.stringify({ metadata: { message_type: type, message_id: String(Math.random()) }, payload }) }); await tick(); };
  settings.chat = true; settings.chatTexts = [{ cmd: 'discord', text: 'discord.gg/xyz' }]; chat.check();
  await send('session_welcome', { session: { id: 's1', keepalive_timeout_seconds: 10 } });
  await send('notification', { event: say('!uptime') }); await send('notification', { event: say('!uptime') });
  assert.deepEqual(ran, ['uptime'], 'zweites Mal innerhalb von 30 s ignoriert');
  await send('notification', { event: say('!discord') });
  assert.equal(calls.at(-1)[1].message, 'discord.gg/xyz');
  const n = calls.length;
  await send('notification', { event: say('!akku') });
  assert.equal(calls.length, n, 'ohne Antwort (Handy-Infos aus) schreibt Stream Relay nichts');
  settings.chat = false; settings.chatTexts = []; chat.check();
});

test('Chat: Verbindung, Befehle, Antwort, Umzug, Abbruch', async () => {
  const sockets = [], calls = [], ran = [], tick = () => new Promise((r) => setImmediate(r));
  const twitch = { user: { id: '1', name: 'Ich' }, can: () => true, api: async (p, q, body) => { calls.push([p, body]); return {}; } };
  const chat = new Chat({ twitch, run: async (c) => { ran.push(c); return `ok ${c}`; }, socket: (url) => { const s = { url, close() { s.closed = true; } }; sockets.push(s); return s; } });
  const send = async (s, type, payload, id = String(Math.random())) => { await s.onmessage({ data: JSON.stringify({ metadata: { message_type: type, message_id: id }, payload }) }); await tick(); };
  chat.check(); assert.equal(sockets.length, 0, 'ausgeschaltet: keine Verbindung');
  settings.chat = true; chat.check();
  assert.equal(sockets[0].url, 'wss://eventsub.wss.twitch.tv/ws');
  await send(sockets[0], 'session_welcome', { session: { id: 's1', keepalive_timeout_seconds: 10 } });
  assert.equal(chat.state, 'on'); assert.equal(calls[0][0], 'eventsub/subscriptions'); assert.equal(calls[0][1].transport.session_id, 's1');

  const own = { chatter_user_id: '1' };
  await send(sockets[0], 'notification', { event: say('!clips', own) }, 'gleich'); await send(sockets[0], 'notification', { event: say('!clips', own) }, 'gleich');
  assert.deepEqual(ran, ['clips'], 'doppelt zugestellte Nachricht zählt einmal');
  assert.deepEqual(calls.at(-1), ['chat/messages', { broadcaster_id: '1', sender_id: '1', message: 'ok clips', reply_parent_message_id: 'm' }]);
  await send(sockets[0], 'notification', { event: say('!stop', own) });
  assert.deepEqual(ran, ['clips'], 'erst nachfragen'); assert.match(calls.at(-1)[1].message, /wirklich beenden/);
  await send(sockets[0], 'notification', { event: say('!stop', own) });
  assert.deepEqual(ran, ['clips', 'stop']);

  await send(sockets[0], 'session_reconnect', { session: { reconnect_url: 'wss://boese.example/ws' } });
  assert.equal(sockets.length, 1, 'fremde Adresse wird ignoriert');
  await send(sockets[0], 'session_reconnect', { session: { reconnect_url: 'wss://cell-a.eventsub.wss.twitch.tv/ws?id=1' } });
  const subs = calls.filter((c) => c[0] === 'eventsub/subscriptions').length;
  await send(sockets[1], 'session_welcome', { session: { id: 's1', keepalive_timeout_seconds: 10 } });
  assert.ok(sockets[0].closed); assert.equal(chat.state, 'on');
  assert.equal(calls.filter((c) => c[0] === 'eventsub/subscriptions').length, subs, 'Umzug ohne neue Anmeldung');
  sockets[1].onclose();
  assert.equal(chat.state, 'connecting'); chat.check(); assert.equal(sockets.length, 2, 'wartet vor dem nächsten Versuch');
  chat.check(Date.now() + 6000); assert.equal(sockets.length, 3);
  settings.chat = false; chat.check();
  assert.equal(chat.state, 'off'); assert.ok(sockets[2].closed);
});

test('Bericht nach dem Stream', () => {
  const file = path.join(dir, 'b.json'), r = new Reports(file); let now = 1e12;
  const run = (n, view, more = {}) => { for (let i = 0; i < n; i++) { r.tick({ running: true, view, ...more }, now); now += 1000; } };
  run(30, 'lost'); run(60, 'live', { phone: { kbps: 4000, rtt: 50 }, viewers: 7 }); run(10, 'weak'); run(20, 'live', { phone: { kbps: 1000 } }); run(5, 'hidden'); run(5, 'lost');
  r.tick({ running: false }, now);
  const x = new Reports(file).last;
  assert.deepEqual(x.outages.map((o) => [o.why, Math.round(o.ms / 1000)]), [['weak', 9]], 'Vorspann und Schluss zählen nicht als Ausfall');
  assert.equal(x.phoneMs, 80e3); assert.equal(x.hiddenMs, 5e3); assert.equal(x.kbps, 3250); assert.equal(x.minKbps, 1000); assert.equal(x.peak, 7); assert.equal(x.end - x.start, 130e3);
  r.tick({ running: true, view: 'live' }, now); r.finish(now + 30e3);
  assert.equal(new Reports(file).last.start, 1e12, 'kurzer Fehlstart ergibt keinen Bericht');
});

test('Problembericht enthält nichts Persönliches', () => {
  const s = anonymize('SteelX in C:\\Users\\Max Muster\\x, D:\\Users\\Max\\a.log, http://192.168.1.20:8787/x?y=1 max@example.org 192.168.178.5 84.12.3.4 127.0.0.1 fe80:1:2:3::1 „Mein Clip“ “My clip” rtmp://live.example/app/geheim', ['SteelX']);
  for (const x of ['SteelX', 'Max', 'example', '178.5', '84.12', '168.1.20', 'fe80', 'Mein Clip', 'My clip', 'geheim']) assert.ok(!s.includes(x), `${x}: ${s}`);
  assert.ok(s.includes('127.0.0.1'));
});

test('Pausenbild: Profilbild, eigenes Bild, nur echte Bilder', async () => {
  const png = path.join(dir, 'bild.png'), out = path.join(dir, 'bild.raw');
  assert.equal(spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'color=red:s=300x300', '-frames:v', '1', png]).status, 0);
  settings.height = 720;
  const real = fetch; let loads = 0;
  globalThis.fetch = async (u) => { assert.equal(u, 'https://static-cdn.jtvnw.net/jtv_user_pictures/x-300x300.png'); loads++; return new Response(fs.readFileSync(png)); };
  const lib = new Library({ user: { id: '1', name: 'Ich', avatar: 'https://static-cdn.jtvnw.net/jtv_user_pictures/x-300x300.png' } }, () => {});
  const at = (x, y) => { // Farbe an einer Stelle des Pausenbilds (1280x720)
    assert.equal(spawnSync(FFMPEG, ['-y', '-i', lib.standby, '-frames:v', '1', '-vf', 'scale=in_color_matrix=bt709,format=rgb24', '-f', 'rawvideo', out]).status, 0);
    const b = fs.readFileSync(out), i = (y * 1280 + x) * 3; return b[i] > 150 && b[i + 1] < 60 ? 'rot' : b[i] < 60 ? 'dunkel' : 'hell';
  };
  await lib.prepareStandby();
  assert.equal(at(640, 270), 'rot', 'Profilbild'); assert.equal(at(640 - 100, 270 - 100), 'dunkel', 'Ecken rund'); assert.equal(at(20, 20), 'dunkel');
  settings.standbyImage = 'none'; await lib.prepareStandby();
  assert.equal(at(640, 270), 'dunkel');
  settings.standbyImage = 'profile'; await lib.prepareStandby();
  assert.equal(loads, 1, 'Profilbild wird nur einmal geladen');
  globalThis.fetch = real;

  await assert.rejects(lib.setStandbyImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), /PNG, JPG oder WebP/);
  await assert.rejects(lib.setStandbyImage(Buffer.from('#EXTM3U\nhttp://127.0.0.1/x')), /PNG, JPG oder WebP/);
  await lib.setStandbyImage(fs.readFileSync(png));
  settings.standbyImage = 'own'; await lib.prepareStandby();
  assert.equal(at(640, 30), 'rot', 'eigenes Bild füllt die Höhe'); assert.equal(at(20, 360), 'dunkel');
  assert.equal(String(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', lib.standby]).stdout).trim().split(/\s+/).sort().join(), 'aac,h264');
  Object.assign(settings, { standbyImage: 'profile', height: 1080 });
});

test('Titel und Kategorie ändern', async () => {
  const tw = new Twitch({}), calls = [];
  await assert.rejects(tw.setChannel({ title: 'x' }), /Nicht bei Twitch angemeldet/);
  tw.user = { id: '7', name: 'Ich' };
  tw.api = async (p, q, body, o) => { calls.push([p, q, body, o]); return { data: p === 'channels' ? [{ title: 'Neu', game_id: '5', game_name: 'IRL' }] : [{ id: '5', name: 'IRL', box_art_url: 'x' }] }; };
  await assert.rejects(tw.setChannel({ title: ' ' }), /1 bis 140/); await assert.rejects(tw.setChannel({ title: 'a'.repeat(141) }), /1 bis 140/); await assert.rejects(tw.setChannel({ title: 'a', gameId: '5&x' }), /Kategorie/);
  await tw.setChannel({ title: ' Neu ', gameId: '5' });
  assert.deepEqual(calls[0], ['channels', [['broadcaster_id', '7']], { title: 'Neu', game_id: '5' }, { method: 'PATCH' }]);
  assert.deepEqual(tw.channel, { title: 'Neu', gameId: '5', game: 'IRL' });
  assert.deepEqual(await tw.categories('irl'), [{ id: '5', name: 'IRL' }]); assert.deepEqual(await tw.categories(' '), []);
});
