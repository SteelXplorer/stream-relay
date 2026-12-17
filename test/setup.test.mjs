// QR-Codes werden mit einem eigenen Leser zurückgelesen, Firewall-Regeln nur ausgewertet, nie gesetzt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-setup-'));
process.env.STREAM_RELAY_DATA = dir; process.env.STREAM_RELAY_LANG = 'de';
const { qrMatrix, dataCodewords, layout, totalCodewords, MASKS } = await import('../src/qr.mjs');
const { evaluate, ruleScript } = await import('../src/firewall.mjs');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Potenztabellen statt der Multiplikation aus dem Erzeuger, damit Fehler dort auffallen
const exp = [1]; for (let i = 1; i < 255; i++) { const x = exp[i - 1] * 2; exp.push(x > 255 ? x ^ 0x11d : x); }
const logT = []; exp.forEach((x, i) => { logT[x] = i; });

function read({ matrix: m, fixed, version: v }) {
  const size = m.length;
  let f = 0; for (let i = 0; i < 8; i++) f |= (m[8][size - 1 - i] ? 1 : 0) << i;
  for (let i = 8; i < 15; i++) f |= (m[size - 15 + i][8] ? 1 : 0) << i;
  f ^= 0x5412;
  assert.equal(f >>> 13, 1, 'Fehlerkorrektur L');
  const mask = MASKS[(f >>> 10) & 7], bits = [];
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let k = 0; k < size; k++) for (const x of [right, right - 1]) { const y = up ? size - 1 - k : k; if (!fixed[y][x]) bits.push(m[y][x] !== mask(x, y) ? 1 : 0); }
  }
  const total = totalCodewords(v);
  assert.ok(bits.length - total * 8 >= 0 && bits.length - total * 8 < 8, 'freie Felder passen zur Version');
  const w = Array.from({ length: total }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
  const { ec, blocks } = layout(v), dataLen = total - ec * blocks, base = Math.floor(dataLen / blocks), long = dataLen % blocks;
  const parts = Array.from({ length: blocks }, () => []); let at = 0;
  for (let i = 0; i <= base; i++) for (let b = 0; b < blocks; b++) if (i < base || b >= blocks - long) parts[b].push(w[at++]);
  const data = parts.flat();
  for (let i = 0; i < ec; i++) for (const p of parts) p.push(w[at++]);
  for (const p of parts) for (let s = 0; s < ec; s++) assert.equal(p.reduce((a, c) => (a ? exp[(logT[a] + s) % 255] : 0) ^ c, 0), 0, 'Prüfsumme');
  const s = data.map((b) => b.toString(2).padStart(8, '0')).join(''), n = v < 10 ? 8 : 16;
  assert.equal(s.slice(0, 4), '0100');
  const len = parseInt(s.slice(4, 4 + n), 2);
  return Buffer.from(Array.from({ length: len }, (_, i) => parseInt(s.slice(4 + n + i * 8, 12 + n + i * 8), 2))).toString();
}

test('QR-Codes aller Größen lassen sich zurücklesen', () => {
  assert.deepEqual(Array.from({ length: 20 }, (_, i) => dataCodewords(i + 1)), // Werte aus der Norm
    [19, 34, 55, 80, 108, 136, 156, 194, 232, 274, 324, 370, 428, 461, 523, 589, 647, 721, 795, 861]);
  const seen = new Set();
  for (let n = 1; n < 850; n += 13) {
    const text = `srt://192.168.1.2:8890?ü${'aB3/'.repeat(300)}`.slice(0, n), q = qrMatrix(text);
    assert.equal(read(q), text); seen.add(q.version);
  }
  assert.equal(seen.size, 20);
});

test('Schwaches Signal: 5 s Durchschnitt, Rückkehr mit Abstand', async () => {
  const { SignalWatch } = await import('../src/signal.mjs');
  const w = new SignalWatch(); let now = 0, bytes = 0;
  const run = (kbps, s, limit = 500) => { for (let i = 0; i < s; i++) { w.push(bytes, now, limit); now += 1000; bytes += kbps * 125; } return w.push(bytes, now, limit); };
  assert.equal(run(300, 4), false, 'am Anfang wird erst gemessen');
  assert.equal(run(300, 3), true);
  assert.equal(run(600, 10), true, 'knapp darüber reicht nicht');
  assert.equal(run(2000, 6), false);
  assert.equal(run(100, 1), false, 'kurzer Einbruch');
  assert.equal(run(2000, 6), false);
  assert.equal(run(100, 10, 0), false, 'abgeschaltet');
});

test('Push meldet nur Wechsel, die anhalten', async () => {
  const { StateNotifier } = await import('../src/push.mjs');
  const got = [], n = new StateNotifier((title) => got.push(title)); let now = 0;
  const run = (state, s) => { for (let i = 0; i < s; i++) n.update(state, now += 1000); };
  run('live', 10); assert.equal(got.length, 0, 'Start wird nicht gemeldet');
  run('lost', 3); run('live', 10); assert.equal(got.length, 0, 'kurzer Aussetzer');
  run('weak', 20); run('live', 20);
  assert.deepEqual(got, ['Signal zu schwach', 'Handybild ist auf Sendung']);
  run(null, 1); run('lost', 10); assert.equal(got.length, 2);
});

test('Import-Link für IRL Pro folgt dem Larix-Format', async () => {
  const { irlProLink } = await import('../src/links.mjs');
  const text = irlProLink('100.101.102.103', 8890, 'live/abcdef234567'), q = new URLSearchParams(text.slice(text.indexOf('?')));
  assert.ok(text.startsWith('larix://set/v1?conn[][url]=srt%3A%2F%2F100.101.102.103%3A8890&'));
  assert.equal(q.get('conn[][srtstreamid]'), 'publish:live/abcdef234567');
  assert.equal(q.get('enc[vid][adaptiveFps]'), 'off');
  assert.equal(read(qrMatrix(text)), text);
});

test('Anschlüsse ohne eigene IPv4 werden erkannt', async () => {
  const { classify } = await import('../src/router.mjs');
  assert.deepEqual(['', '0.0.0.0', '100.72.1.1', '10.0.0.5', '192.168.1.2'].map((ip) => classify(true, ip)), Array(5).fill('shared'));
  assert.equal(classify(true, '93.184.216.34'), 'ok');
  assert.equal(classify(false, ''), 'unknown');
});

test('Ablehnungen werden verständlich erklärt', async () => {
  const { explainReject } = await import('../src/reject.mjs');
  const x = (r, p = 'SRT') => explainReject(`2026/12/17 01:48:46 INF [${p}] [conn 192.168.178.50:49411] closed: ${r}`);
  assert.equal(x('EOF'), null);
  assert.equal(x('invalid rtmp version (71)', 'RTMP').reach, true);
  assert.equal(x("path 'live/falsch' is not configured").ip, '192.168.178.50');
  assert.match(x("invalid stream ID '': stream ID must be").text, /fehlt/);
  assert.match(x("invalid stream ID 'live/abc': stream ID must be").text, /falsche Form/);
  const typo = (sent) => explainReject(`INF [SRT] [conn 100.1.1.1:44345] closed: path 'live/${sent}' is not configured`, 'abcdef76b1e4').text;
  assert.match(typo('abcdef76ble4'), /Das 10\. Zeichen nach „live\/“ ist „l“ \(kleines L\), richtig ist „1“ \(Ziffer Eins\)/);
  assert.match(typo('abcdef76b1e4 '), /13 statt 12/);
  assert.match(typo('zzzzzzzzzzzz'), /anderer Schlüssel/);
  assert.match(x("invalid stream ID 'Publish:live/abc': stream").text, /kleingeschrieben/);
  assert.match(x('passphrase is missing').text, /Passphrase/);
  assert.match(x("path 'live/falsch' is not configured", 'RTMP').text, /Stream-Schlüssel/);
});

test('Firewall-Regeln werden richtig bewertet', () => {
  const allow = (protocol, profiles, ports = '*') => ({ action: 1, protocol, profiles, ports }), state = (profile, ...rules) => evaluate({ profile, enabled: true, rules });
  assert.equal(state(2).ok, false);
  assert.equal(state(4, allow(17, 4), allow(6, 4)).ok, true);
  assert.equal(state(2, allow(17, 4), allow(6, 4)).ok, false, 'Freigabe gilt nur im anderen Netzwerktyp');
  assert.equal(state(2, allow(17, 3, '8890'), allow(6, 3, '1935')).ok, true);
  assert.equal(state(2, allow(17, 3, '8890'), allow(6, 3, '1935'), { action: 0, protocol: 17, profiles: 2, ports: '*' }).srt, false, 'Blockieren gewinnt');
  assert.equal(evaluate({ profile: 2, enabled: false, rules: [] }).ok, true);
  assert.match(ruleScript(), /-Protocol UDP -LocalPort 8890/);
});

test('Updates: nur neuere Versionen aus dem eigenen Projekt mit Prüfsumme', async () => {
  const { newer, readRelease } = await import('../src/update.mjs');
  assert.ok(newer('v1.10.0', '1.9.9')); assert.ok(newer('2.0.0', '1.99.99'));
  for (const v of ['1.4.0', 'v1.3.9', 'v1.5', 'v1.5.0-beta', 'quatsch', undefined]) assert.equal(newer(v, '1.4.0'), false, String(v));
  const base = 'https://github.com/a/b/releases/download/', sha = 'ab'.repeat(32);
  const rel = (asset = {}, more = {}) => ({ tag_name: 'v1.5.0', assets: [{ name: 'StreamRelay-Setup.exe', size: 1000, digest: `sha256:${sha}`, browser_download_url: `${base}v1.5.0/StreamRelay-Setup.exe`, ...asset }], ...more });
  assert.deepEqual(readRelease(rel(), '1.4.0', base), { version: '1.5.0', file: { url: `${base}v1.5.0/StreamRelay-Setup.exe`, sha, size: 1000 } });
  for (const bad of [{ digest: null }, { digest: 'sha256:kurz' }, { size: 1e12 }, { name: 'Anderes.exe' }, { browser_download_url: 'https://example.com/StreamRelay-Setup.exe' }]) assert.equal(readRelease(rel(bad), '1.4.0', base).file, null);
  assert.equal(readRelease(rel({}, { prerelease: true }), '1.4.0', base), null);
  assert.equal(readRelease(rel(), '1.5.0', base), null);
});
