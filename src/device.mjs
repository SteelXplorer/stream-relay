// Akku, WLAN und Ort vom Handy. iPhone: Moblin verbindet sich über seine Fernsteuerung („Streamer“) mit uns.
// Android: MacroDroid ruft regelmäßig eine Adresse mit dem Akkustand auf. Beides nur, wenn eingeschaltet.
import http from 'node:http';
import crypto from 'node:crypto';
import { BIND, PORTS, settings } from './config.mjs';
import { log } from './log.mjs';
import { t } from './i18n.mjs';

const STALE = 5 * 60e3; // ältere Werte gelten nicht mehr
const POLL = 20e3;
const MAX = 4 << 20;
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64');
/** Anmeldung wie in Moblin: base64(sha256(base64(sha256(passwort + salt)) + challenge)) */
export const moblinHash = (password, salt, challenge) => sha(sha(password + salt) + challenge);
const level = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null; };
const text = (v, n = 60) => (typeof v === 'string' ? v.replace(/\p{Cc}/gu, '').trim().slice(0, n) : '');

/** Kleinste WebSocket-Gegenstelle nach RFC 6455, reicht für JSON-Nachrichten von Moblin */
export function upgrade(req, socket, { onText, onClose }) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return null; }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
  const frame = (payload, op) => {
    const n = payload.length, head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), Buffer.alloc(8)]);
    if (n >= 65536) head.writeBigUInt64BE(BigInt(n), 2);
    return Buffer.concat([head, payload]);
  };
  const ws = {
    send: (s) => { if (!socket.destroyed) socket.write(frame(Buffer.from(s), 1)); },
    close: () => { if (!socket.destroyed) { socket.end(frame(Buffer.alloc(0), 8)); setTimeout(() => socket.destroy(), 1000).unref(); } },
  };
  let buf = Buffer.alloc(0), parts = [], size = 0;
  socket.setNoDelay(true);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f;
      let n = buf[1] & 0x7f, off = 2;
      if (!(buf[1] & 0x80)) return socket.destroy(); // Handy muss maskieren
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); off = 4; } else if (n === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > MAX) return socket.destroy(); n = Number(big); off = 10; }
      if (n > MAX) return socket.destroy();
      if (buf.length < off + 4 + n) return;
      const mask = buf.subarray(off, off + 4), data = Buffer.from(buf.subarray(off + 4, off + 4 + n));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + n);
      if (op === 8) { ws.close(); return; }
      if (op === 9) { if (!socket.destroyed) socket.write(frame(data, 10)); continue; }
      if (op > 2) continue;
      parts.push(data); size += n;
      if (size > MAX) return socket.destroy();
      if (fin) { const msg = Buffer.concat(parts).toString('utf8'); parts = []; size = 0; onText(msg); }
    }
  });
  socket.on('error', () => {});
  socket.on('close', onClose);
  return ws;
}

export class Device {
  battery = null; charging = false; wifi = ''; city = ''; country = ''; flag = ''; source = ''; at = 0;
  state = 'off'; error = '';
  #server = null; #ws = null; #poll = null; #id = 0; #port = 0;

  get fresh() { return this.at > 0 && Date.now() - this.at < STALE; }
  get status() {
    const f = this.fresh, where = f && settings.phoneWhere;
    return { state: this.state, error: this.error, connected: !!this.#ws, source: f ? this.source : '', battery: f ? this.battery : null, charging: f && this.charging,
      wifi: f ? this.wifi : '', city: where ? this.city : '', country: where ? this.country : '', flag: where ? this.flag : '', at: this.at, port: PORTS.phone };
  }
  /** Text für !wo, leer, wenn nichts bekannt oder nicht erlaubt */
  get place() { return this.fresh && settings.phoneWhere ? [this.city, this.country].filter(Boolean).join(', ') : ''; }

  /** Jede Sekunde: Empfang starten oder beenden, wie eingestellt */
  check() {
    if (settings.phoneInfo && !this.#server) this.#listen();
    else if (!settings.phoneInfo && this.#server) this.stop();
  }
  stop() {
    this.#drop(); this.#server?.close(); this.#server = null; this.state = 'off'; this.error = '';
    Object.assign(this, { battery: null, charging: false, wifi: '', city: '', country: '', flag: '', source: '', at: 0 });
  }
  #listen() {
    const srv = http.createServer((req, res) => this.#http(req, res));
    srv.on('upgrade', (req, socket) => this.#upgrade(req, socket));
    srv.on('error', (e) => {
      this.error = e.code === 'EADDRINUSE' ? t`Port ${PORTS.phone} ist schon belegt.` : e.message; this.state = 'error';
      log('warn', t`Empfang für Handy-Infos: ${this.error}`);
    });
    srv.headersTimeout = 10e3; srv.requestTimeout = 10e3;
    this.#server = srv; this.state = 'starting'; this.#port = PORTS.phone;
    srv.listen(this.#port, BIND || undefined, () => { this.state = 'on'; this.error = ''; });
  }
  #authorized(key) {
    const a = Buffer.from(String(key ?? '')), b = Buffer.from(settings.phoneKey);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  /** Android: GET /android/<schlüssel>?akku=57 (MacroDroid: [battery]) */
  #http(req, res) {
    const reply = (code, body) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
    let url; try { url = new URL(req.url, 'http://x'); } catch { return reply(400, 'bad request'); }
    const m = url.pathname.match(/^\/android\/([a-z0-9]{8,40})\/?$/);
    if (!m || !this.#authorized(m[1])) return reply(404, 'not found');
    const b = level(url.searchParams.get('akku') ?? url.searchParams.get('battery'));
    if (b === null) return reply(400, t`akku fehlt`);
    const c = String(url.searchParams.get('laden') ?? url.searchParams.get('charging') ?? '').toLowerCase();
    this.#update({ battery: b, charging: ['1', 'true', 'on', 'an', 'ja', 'yes', 'connected'].includes(c), source: 'android' });
    reply(200, 'ok');
  }
  #upgrade(req, socket) {
    if (!/^\/moblin\/?$/.test(new URL(req.url, 'http://x').pathname)) return socket.destroy();
    const challenge = crypto.randomBytes(24).toString('base64'), salt = crypto.randomBytes(24).toString('base64');
    let identified = false;
    const ws = upgrade(req, socket, {
      onText: (s) => { let m; try { m = JSON.parse(s); } catch { return; } this.#moblin(ws, m, () => identified, (v) => { identified = v; }, challenge, salt); },
      onClose: () => { if (this.#ws === ws) { this.#drop(); log('info', t`Moblin hat die Verbindung für Handy-Infos getrennt`); } },
    });
    if (!ws) return;
    setTimeout(() => { if (!identified) ws.close(); }, 15e3).unref();
    ws.send(JSON.stringify({ hello: { apiVersion: '0.1', authentication: { challenge, salt } } }));
  }
  #moblin(ws, m, isIn, setIn, challenge, salt) {
    if (m.identify) {
      if (isIn()) return;
      if (String(m.identify.authentication) !== moblinHash(settings.phoneKey, salt, challenge)) {
        ws.send(JSON.stringify({ identified: { result: { wrongPassword: {} } } }));
        log('warn', t`Moblin wurde abgewiesen: falsches Passwort. Scanne den Code für Handy-Infos neu.`);
        return ws.close();
      }
      setIn(true);
      ws.send(JSON.stringify({ identified: { result: { ok: {} } } }));
      this.#drop(); this.#ws = ws;
      log('ok', t`Moblin liefert Handy-Infos`);
      const ask = () => this.#request({ getStatus: {} });
      ask(); this.#poll = setInterval(ask, POLL); this.#poll.unref?.();
      // Stadt und Land löst Moblin selbst auf dem Handy auf; Koordinaten nutzen wir nicht
      if (settings.phoneWhere) this.#request({ startStats: { filter: { geography: true, weather: false, gForce: false } } });
      return;
    }
    if (!isIn()) return;
    if ('ping' in m) return ws.send(JSON.stringify({ pong: {} }));
    const r = m.response?.data?.getStatus, ev = m.event?.data;
    if (r) this.#general(r.general);
    if (ev?.status) this.#general(ev.status.general);
    if (ev?.stats?.data && settings.phoneWhere) {
      const d = ev.stats.data;
      this.#update({ city: text(d.city), country: text(d.country), flag: text(d.countryFlag, 8) });
    }
  }
  #general(g) {
    if (!g) return;
    const p = { source: 'moblin' };
    if ('batteryLevel' in g) p.battery = level(g.batteryLevel);
    if ('batteryCharging' in g) p.charging = !!g.batteryCharging;
    if ('wiFiSsid' in g) p.wifi = text(g.wiFiSsid);
    this.#update(p);
  }
  #update(p) { Object.assign(this, p); this.at = Date.now(); }
  #request(data) { this.#ws?.send(JSON.stringify({ request: { id: ++this.#id, data } })); }
  #drop() { clearInterval(this.#poll); this.#poll = null; const ws = this.#ws; this.#ws = null; ws?.close(); }
  /** Nach dem Einschalten von „Ort zeigen“ den Ort nachfordern */
  whereChanged() { if (this.#ws) this.#request(settings.phoneWhere ? { startStats: { filter: { geography: true, weather: false, gForce: false } } } : { stopStats: {} }); if (!settings.phoneWhere) Object.assign(this, { city: '', country: '', flag: '' }); }
}
