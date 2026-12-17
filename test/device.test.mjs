// Handy-Infos: Moblin-Fernsteuerung (WebSocket), MacroDroid-Adresse, Akku-Warnung, Firewall. Nur lokal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-device-'));
Object.assign(process.env, { STREAM_RELAY_DATA: dir, STREAM_RELAY_LANG: 'de', STREAM_RELAY_APP_CONFIG: path.join(dir, 'app.json'), STREAM_RELAY_PHONE: String(20000 + Math.floor(Math.random() * 20000)), STREAM_RELAY_BIND: '127.0.0.1' });
const { settings, PORTS } = await import('../src/config.mjs');
const { Device, moblinHash } = await import('../src/device.mjs');
const { moblinRemoteLink } = await import('../src/links.mjs');
const { evaluate } = await import('../src/firewall.mjs');

const wait = async (fn, ms = 3000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('Zeit abgelaufen'); await new Promise((r) => setTimeout(r, 20)); } };
const base = () => `127.0.0.1:${PORTS.phone}`;

/** Spielt Moblin: verbindet sich, meldet sich an, beantwortet getStatus */
function moblin(password, { battery = 57, charging = false } = {}) {
  const ws = new WebSocket(`ws://${base()}/moblin`), got = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data); got.push(m);
    if (m.hello) { const a = m.hello.authentication; ws.send(JSON.stringify({ identify: { streamerId: 'x', authentication: moblinHash(password, a.salt, a.challenge) } })); }
    if (m.request?.data?.getStatus) ws.send(JSON.stringify({ response: { id: m.request.id, result: { ok: {} }, data: { getStatus: { general: { batteryLevel: battery, batteryCharging: charging, wiFiSsid: 'Heimnetz' }, topLeft: {}, topRight: {} } } } }));
    if (m.request?.data?.startStats) ws.send(JSON.stringify({ event: { data: { stats: { data: { city: 'Leipzig', country: 'Deutschland', countryFlag: '🇩🇪', latitude: 51.3, longitude: 12.4 } } } } }));
  };
  return { ws, got };
}

test('Anmeldung wie in Moblin', () => {
  // base64(sha256(base64(sha256(passwort + salt)) + challenge)), Werte selbst nachgerechnet
  assert.equal(moblinHash('geheim', 'salz', 'aufgabe'), 'dH9EreIRCH4Lam2IRzWE2Hnml8CJQCAAujWvpb1J1KM=');
  const link = moblinRemoteLink('ws://192.168.1.5:8891/moblin', 'abc');
  assert.deepEqual(JSON.parse(decodeURI(link.replace('moblin://?', ''))), { remoteControl: { streamer: { enabled: true, url: 'ws://192.168.1.5:8891/moblin' }, password: 'abc' } });
});

test('Ausgeschaltet: kein Empfang', async () => {
  const d = new Device();
  d.check();
  await assert.rejects(fetch(`http://${base()}/android/${settings.phoneKey}?akku=50`));
  assert.equal(d.status.state, 'off');
});

test('Moblin liefert Akku und WLAN, Ort nur mit Erlaubnis und ohne Koordinaten', async (t) => {
  settings.phoneInfo = true; settings.phoneWhere = false;
  const d = new Device(); t.after(() => { settings.phoneInfo = false; d.check(); });
  d.check(); await wait(() => d.state === 'on');
  const bad = moblin('falsch');
  await wait(() => bad.got.some((m) => m.identified));
  assert.deepEqual(bad.got.find((m) => m.identified).identified.result, { wrongPassword: {} });
  assert.equal(d.status.battery, null);

  const ok = moblin(settings.phoneKey);
  await wait(() => d.status.battery === 57);
  assert.deepEqual(ok.got.find((m) => m.identified).identified.result, { ok: {} });
  assert.equal(d.status.source, 'moblin'); assert.equal(d.status.wifi, 'Heimnetz'); assert.equal(d.status.city, '');
  assert.ok(!ok.got.some((m) => m.request?.data?.startStats), 'ohne „Ort zeigen“ wird der Ort nicht abgefragt');
  assert.equal(d.place, '');

  settings.phoneWhere = true; d.whereChanged();
  await wait(() => d.status.city === 'Leipzig');
  assert.equal(d.place, 'Leipzig, Deutschland'); assert.equal(d.status.flag, '🇩🇪');
  assert.ok(!JSON.stringify(d.status).includes('51.3'), 'Koordinaten werden nicht übernommen');
  ok.ws.send(JSON.stringify({ ping: {} }));
  await wait(() => ok.got.some((m) => 'pong' in m));
  ok.ws.close();
  await wait(() => !d.status.connected);
  settings.phoneWhere = false;
});

test('Android über MacroDroid: nur mit richtigem Schlüssel und gültigem Wert', async (t) => {
  settings.phoneInfo = true;
  const d = new Device(); t.after(() => { settings.phoneInfo = false; d.check(); });
  d.check(); await wait(() => d.state === 'on');
  assert.equal((await fetch(`http://${base()}/android/falsch123?akku=50`)).status, 404);
  assert.equal((await fetch(`http://${base()}/android/${settings.phoneKey}?akku=500`)).status, 400);
  assert.equal((await fetch(`http://${base()}/android/${settings.phoneKey}?akku=12`)).status, 200);
  assert.equal(d.status.battery, 12); assert.equal(d.status.source, 'android'); assert.equal(d.status.charging, false);
  await fetch(`http://${base()}/android/${settings.phoneKey}?akku=13&laden=on`);
  assert.equal(d.status.charging, true);
  assert.equal((await fetch(`http://${base()}/sonstwas`)).status, 404);
});

test('Firewall: Handy-Infos brauchen eine eigene Freigabe für Stream Relay', () => {
  const r = (app, protocol, ports) => ({ app, action: 1, protocol, ports, profiles: 7 });
  const mtx = [r('mtx', 17, String(PORTS.srt)), r('mtx', 6, String(PORTS.rtmp))];
  assert.deepEqual([evaluate({ profile: 2, enabled: true, rules: mtx }).ok, evaluate({ profile: 2, enabled: true, rules: mtx }).phone], [true, false]);
  assert.equal(evaluate({ profile: 2, enabled: true, rules: [...mtx, r('node', 6, String(PORTS.phone))] }).phone, true);
  assert.equal(evaluate({ profile: 2, enabled: true, rules: [...mtx, r('mtx', 6, String(PORTS.phone))] }).phone, false, 'MediaMTX-Regel zählt nicht');
});
