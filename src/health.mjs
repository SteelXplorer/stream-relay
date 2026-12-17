// Zustand während des Streams: Upload, Verbindung zu Twitch, PC, Grafikkarte, OBS und Twitch selbst.
// Gemessen wird nur auf diesem PC. Hinaus geht nur ein leerer Verbindungsaufbau zum Twitch-Server, um die Laufzeit zu messen.
import os from 'node:os';
import net from 'node:net';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { settings } from './config.mjs';
import { hide, log } from './log.mjs';
import { notify } from './push.mjs';
import { t } from './i18n.mjs';

export const STEP = 2000;
const KEEP = 900; // 30 Minuten Verlauf
const NET_EVERY = 5000, OBS_WINDOW = 30e3, RELEASE = 6000, PUSH_AGAIN = 600e3;

/** Auslastung aller Kerne seit dem letzten Aufruf, in Prozent */
export class CpuMeter {
  #prev = null;
  read(cpus = os.cpus()) {
    let idle = 0, total = 0;
    for (const c of cpus) { for (const v of Object.values(c.times)) total += v; idle += c.times.idle; }
    const p = this.#prev;
    this.#prev = { idle, total };
    if (!p || total <= p.total) return null;
    return Math.max(0, Math.min(100, Math.round(100 * (1 - (idle - p.idle) / (total - p.total)))));
  }
}

// --- Grafikkarte: Leistungsindikatoren von Windows über typeperf, das zu Windows gehört ----------------------
const GPU_COUNTERS = ['\\GPU Engine(*engtype_3D)\\Utilization Percentage', '\\GPU Engine(*engtype_VideoEncode)\\Utilization Percentage'];
const csv = (line) => line.trim().replace(/^"|"$/g, '').split('","');
/** Spalten der Kopfzeile: Grafikkarte (luid) und Art der Einheit */
export function gpuColumns(header) {
  return csv(header).map((c) => { const m = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+_eng_\d+_engtype_(\w+)\)/i.exec(c); return m && { luid: m[1], type: m[2] }; });
}
/** Summe je Grafikkarte, davon die am stärksten belastete */
export function gpuLoad(cols, line) {
  const v = csv(line), sum = {};
  cols.forEach((c, i) => { const n = parseFloat(v[i]); if (c && Number.isFinite(n)) { const k = `${c.type}|${c.luid}`; sum[k] = (sum[k] ?? 0) + n; } });
  const top = (type) => { const l = Object.entries(sum).filter(([k]) => k.startsWith(`${type}|`)).map(([, n]) => n); return l.length ? Math.min(100, Math.round(Math.max(...l))) : null; };
  return { gpu: top('3D'), enc: top('VideoEncode') };
}
export class GpuMeter {
  gpu = null; enc = null; available = process.platform === 'win32';
  #proc = null; #want = false; #fails = 0;
  set(want) {
    this.#want = want && this.available;
    if (this.#want && !this.#proc) this.#start();
    if (!this.#want && this.#proc) { this.#proc.kill(); this.#proc = null; this.gpu = this.enc = null; }
  }
  #start() {
    // Mit Platzhaltern werden die Programme nur beim Start gesucht. Deshalb jede Minute neu starten.
    const p = spawn('typeperf', [...GPU_COUNTERS, '-si', '2', '-sc', '30'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let cols = null, rest = '', got = false;
    this.#proc = p;
    p.stdout.setEncoding('latin1');
    p.stdout.on('data', (d) => {
      const lines = (rest + d).split(/\r?\n/); rest = lines.pop();
      for (const l of lines) {
        if (!l.startsWith('"')) continue;
        if (!cols) { cols = gpuColumns(l); continue; }
        Object.assign(this, gpuLoad(cols, l)); got = true;
      }
    });
    p.on('error', () => {});
    p.on('close', () => {
      if (this.#proc !== p) return;
      this.#proc = null;
      this.#fails = got ? 0 : this.#fails + 1;
      if (this.#fails >= 3) { this.available = false; this.gpu = this.enc = null; log('info', t`Die Auslastung der Grafikkarte lässt sich auf diesem PC nicht messen.`); return; }
      if (this.#want) setTimeout(() => { if (this.#want && !this.#proc) this.#start(); }, 500).unref();
    });
  }
}

// --- Netzwerk: Laufzeit eines Verbindungsaufbaus zum Twitch-Server, ohne Daten zu senden -------------------
function tcpTime(ip, port, timeout = 3000) {
  return new Promise((ok, no) => {
    const start = performance.now(), s = net.connect({ host: ip, port });
    const done = (e) => { s.destroy(); if (e) no(e); else ok(Math.round(performance.now() - start)); };
    s.setTimeout(timeout, () => done(new Error('timeout')));
    s.once('connect', () => done()); s.once('error', done);
  });
}
export class NetMeter {
  rtt = null; loss = null; host = '';
  #tries = []; #ip = null; #ipAt = 0; #busy = false;
  constructor({ connect = tcpTime, lookup = (h) => dns.lookup(h).then((a) => a.address) } = {}) { this.connect = connect; this.lookup = lookup; }
  async measure(host, port, now = Date.now()) {
    if (this.#busy) return;
    this.#busy = true;
    if (host !== this.host) { this.host = host; this.#tries = []; this.#ip = null; this.rtt = this.loss = null; }
    let ms = null;
    try {
      if (!this.#ip || now - this.#ipAt > 300e3) { this.#ip = await this.lookup(host); this.#ipAt = now; }
      ms = await this.connect(this.#ip, port);
    } catch { this.#ip = null; /* zählt als verloren */ } finally { this.#busy = false; }
    this.#tries.push(ms); if (this.#tries.length > 12) this.#tries.shift(); // eine Minute
    const good = this.#tries.filter((x) => x !== null).slice(-3).sort((a, b) => a - b);
    this.rtt = good.length ? good[Math.floor(good.length / 2)] : null;
    this.loss = this.#tries.length >= 4 ? Math.round((this.#tries.filter((x) => x === null).length / this.#tries.length) * 100) : null;
  }
  reset() { this.host = ''; this.#tries = []; this.rtt = this.loss = null; }
}

// --- OBS über obs-websocket (ab OBS 28 eingebaut) -----------------------------------------------------------
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64');
const pct = (part, all) => (all > 0 ? Math.round((part / all) * 1000) / 10 : 0);
export class ObsWatch {
  state = 'off'; error = ''; version = ''; stats = null; lost = false; scenes = []; scene = '';
  #ws = null; #retryAt = 0; #tries = 0; #pending = new Map(); #id = 0; #hist = []; #polling = false; #sceneAt = 0;
  constructor({ socket = (url) => new WebSocket(url) } = {}) { this.socket = socket; }
  get status() {
    const x = this.stats;
    return { state: this.state, error: this.error, version: this.version, scenes: this.scenes, scene: this.scene, stream: x && { on: x.streaming, reconnecting: x.reconnecting, duration: x.duration, kbps: x.kbps } };
  }

  /** Alle 2 s aufrufen: verbindet, fragt ab, trennt je nach Einstellung. */
  check(now = Date.now()) {
    if (!settings.obsWatch) { if (this.state !== 'off') this.#drop(); this.state = 'off'; this.error = ''; this.lost = false; this.#tries = 0; this.#retryAt = 0; return; }
    if (this.state === 'on') return this.#poll(now);
    if (!this.#ws && now >= this.#retryAt) this.#connect();
  }
  /** Nach geänderter Adresse oder geändertem Passwort sofort neu verbinden */
  reconnect() { this.#drop(); this.state = 'off'; this.#retryAt = 0; this.#tries = 0; this.lost = false; }
  #drop() {
    const ws = this.#ws; this.#ws = null; this.stats = null; this.#hist = []; this.scenes = []; this.scene = ''; this.#sceneAt = 0;
    for (const [, p] of this.#pending) p.no(new Error('closed'));
    this.#pending.clear();
    try { ws?.close(); } catch { /* schon zu */ }
  }
  #connect() {
    const ws = this.socket(`ws://127.0.0.1:${settings.obsPort}`);
    this.#ws = ws; if (this.state !== 'on') this.state = 'connecting';
    ws.onmessage = ({ data }) => {
      if (this.#ws !== ws) return;
      let m; try { m = JSON.parse(data); } catch { return; }
      if (m.op === 0) { // Hello
        const a = m.d?.authentication, d = { rpcVersion: 1, eventSubscriptions: 0 };
        this.version = String(m.d?.obsWebSocketVersion ?? '');
        if (a) {
          if (!settings.obsPassword) { this.#fail(t`OBS verlangt ein Passwort. Trage es unten ein.`, 60e3); return; }
          hide(settings.obsPassword);
          d.authentication = sha(sha(settings.obsPassword + a.salt) + a.challenge);
        }
        ws.send(JSON.stringify({ op: 1, d }));
      } else if (m.op === 2) { // Identified
        if (this.state !== 'on') log('ok', t`Mit OBS verbunden`);
        this.state = 'on'; this.error = ''; this.#tries = 0; this.lost = false;
      } else if (m.op === 7) {
        const p = this.#pending.get(m.d?.requestId);
        if (!p) return;
        this.#pending.delete(m.d.requestId);
        if (m.d.requestStatus?.result) p.ok(m.d.responseData ?? {}); else p.no(new Error(m.d.requestStatus?.comment || 'OBS'));
      }
    };
    ws.onclose = (e) => {
      if (this.#ws !== ws) return;
      const was = this.state === 'on';
      if (e?.code === 4009) return this.#fail(t`OBS lehnt das Passwort ab.`, 60e3);
      this.#fail(was ? t`Verbindung zu OBS verloren` : t`OBS läuft nicht, oder der WebSocket-Server ist in OBS aus.`);
      if (was) this.lost = true;
    };
    ws.onerror = () => {};
  }
  #fail(message, wait) {
    this.#drop();
    this.state = 'error'; this.error = message;
    this.#retryAt = Date.now() + (wait ?? Math.min(30, 5 * 2 ** this.#tries++) * 1000);
  }
  /** Wechselt die Programmszene in OBS */
  async setScene(name) {
    if (this.state !== 'on') throw new Error(t`Nicht mit OBS verbunden`);
    await this.#request('SetCurrentProgramScene', { sceneName: name });
    this.scene = name;
  }
  #request(type, data) {
    const id = String(++this.#id), ws = this.#ws;
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { this.#pending.delete(id); no(new Error('timeout')); }, 3000);
      this.#pending.set(id, { ok: (x) => { clearTimeout(timer); ok(x); }, no: (e) => { clearTimeout(timer); no(e); } });
      ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId: id, ...(data && { requestData: data }) } }));
    });
  }
  async #poll(now) {
    if (this.#polling) return;
    this.#polling = true;
    try {
      // Szenenliste seltener, für die Auswahl „bei schwachem Signal“
      if (now - this.#sceneAt >= 6000 || now < this.#sceneAt) {
        this.#sceneAt = now;
        const l = await this.#request('GetSceneList');
        this.scenes = (l.scenes ?? []).map((x) => String(x.sceneName)).filter(Boolean).reverse().slice(0, 100);
        this.scene = String(l.currentProgramSceneName ?? '');
      }
      const [st, ss] = await Promise.all([this.#request('GetStats'), this.#request('GetStreamStatus')]);
      const h = this.#hist, x = { now, rT: st.renderTotalFrames, rS: st.renderSkippedFrames, eT: st.outputTotalFrames, eS: st.outputSkippedFrames, nT: ss.outputTotalFrames, nS: ss.outputSkippedFrames, bytes: ss.outputBytes };
      // Zähler fangen nach Neustart von OBS oder des Streams wieder bei null an
      if (h.length && (x.rT < h.at(-1).rT || x.nT < h.at(-1).nT)) h.length = 0;
      h.push(x); while (h.length > 2 && now - h[1].now >= OBS_WINDOW) h.shift();
      const a = h[0], d = (k) => x[k] - a[k], sec = (now - a.now) / 1000;
      this.stats = {
        streaming: !!ss.outputActive, reconnecting: !!ss.outputReconnecting, duration: ss.outputActive ? Math.max(0, Number(ss.outputDuration) || 0) : 0, fps: Math.round(st.activeFps ?? 0), cpu: Math.round(st.cpuUsage ?? 0), congestion: ss.outputCongestion ?? null,
        drop: pct(d('nS'), d('nT')), render: pct(d('rS'), d('rT')), encode: pct(d('eS'), d('eT')),
        kbps: ss.outputActive && sec > 0 ? Math.round((d('bytes') * 8) / 1000 / sec) : 0,
      };
    } catch { /* nächster Versuch in 2 s */ } finally { this.#polling = false; }
  }
}

// --- Warnungen -----------------------------------------------------------------------------------------------
export const ALERTS = () => ({
  upload: [t`Upload kommt nicht hinterher`, t`Senke die Bitrate oder prüfe, ob gerade jemand im Netz viel herunterlädt.`],
  net: [t`Verbindung zu Twitch wackelt`, t`Der Twitch-Server antwortet langsam oder gar nicht.`],
  cpu: [t`Prozessor ist ausgelastet`, t`Schließe Programme, die du gerade nicht brauchst.`],
  ram: [t`Arbeitsspeicher ist fast voll`, t`Schließe Programme oder Browser-Tabs, die du gerade nicht brauchst.`],
  gpu: [t`Grafikkarte ist ausgelastet`, t`Senke die Grafikeinstellungen im Spiel oder begrenze dort die Bildrate.`],
  obsDrop: [t`OBS verliert Bilder beim Senden`, t`Dein Upload schafft die Bitrate nicht. Senke sie in OBS.`],
  obsRender: [t`OBS kommt beim Zeichnen nicht hinterher`, t`Die Grafikkarte ist überlastet. Begrenze die Bildrate im Spiel.`],
  obsEncode: [t`OBS kommt beim Kodieren nicht hinterher`, t`Wähle in OBS einen Hardware-Encoder oder eine niedrigere Auflösung.`],
  obsGone: [t`Verbindung zu OBS verloren`, t`Läuft OBS noch?`],
  battery: [t`Handy-Akku fast leer`, t`Unter 15 Prozent. Schließ eine Powerbank an.`],
  twitchOff: [t`Twitch zeigt den Stream nicht als live`, t`Das Bild kommt bei Twitch nicht an. Sieh auf deinem Kanal nach.`],
});
// Einschalten ab „on“, ausschalten erst, wenn „off“ 6 s lang gilt. Fehlende Werte lösen nichts aus.
const RULES = [
  { id: 'upload', on: (s) => s.backlog >= 3, off: (s) => !(s.backlog >= 1), hold: 6e3 },
  { id: 'net', on: (s) => s.loss >= 25 || s.rtt >= 300, off: (s) => !(s.loss >= 10) && !(s.rtt >= 200), hold: 10e3 },
  { id: 'cpu', on: (s) => s.cpu >= 90, off: (s) => !(s.cpu >= 80), hold: 20e3 },
  { id: 'ram', on: (s) => s.ram >= 92, off: (s) => !(s.ram >= 88), hold: 20e3 },
  { id: 'gpu', on: (s) => s.gpu >= 95, off: (s) => !(s.gpu >= 85), hold: 20e3 },
  { id: 'obsDrop', on: (s) => s.obsDrop >= 1, off: (s) => !(s.obsDrop >= 0.3), hold: 4e3 },
  { id: 'obsRender', on: (s) => s.obsRender >= 2, off: (s) => !(s.obsRender >= 0.5), hold: 6e3 },
  { id: 'obsEncode', on: (s) => s.obsEncode >= 2, off: (s) => !(s.obsEncode >= 0.5), hold: 6e3 },
  { id: 'obsGone', on: (s) => s.obsGone, off: (s) => !s.obsGone, hold: 6e3 },
  { id: 'battery', on: (s) => s.battery != null && s.battery < 15 && !s.charging, off: (s) => s.battery == null || s.battery >= 18 || s.charging, hold: 5e3 },
  { id: 'twitchOff', on: (s) => s.twitchOff, off: (s) => !s.twitchOff, hold: 0 },
];

/**
 * ctx liefert die Werte aus dem übrigen Programm:
 * onAir(), outKbps(), backlog(), phoneKbps(), viewers(), twitchOff(now), target() -> { host, port }
 */
export class Health {
  current = null; history = [];
  #alarms = {}; #wantUntil = 0; #netAt = 0; #pushed = {};

  constructor(ctx, { cpu = new CpuMeter(), gpu = new GpuMeter(), net: meter = new NetMeter(), obs = new ObsWatch(), send = notify } = {}) {
    Object.assign(this, { ctx, cpu, gpu, net: meter, obs, send });
  }
  start() { setInterval(() => this.step(Date.now()), STEP).unref(); }
  /** Das Dashboard zeigt den Zustand: auch ohne Stream messen */
  watch(now = Date.now()) { this.#wantUntil = now + 15e3; }

  get alerts() {
    const text = ALERTS();
    return Object.entries(this.#alarms).filter(([, a]) => a.active).sort((a, b) => a[1].at - b[1].at)
      .map(([id, a]) => ({ id, at: a.at, text: text[id][0], hint: text[id][1] }));
  }
  get status() {
    return { current: this.current, alerts: this.alerts, obs: this.obs.status, gpu: this.gpu.available, texts: Object.fromEntries(Object.entries(ALERTS()).map(([k, [v]]) => [k, v])) };
  }
  since(ts) { return this.history.filter((s) => s.t > ts); }

  step(now) {
    const air = this.ctx.onAir(), want = air || now < this.#wantUntil;
    this.obs.check(now);
    this.gpu.set(want);
    if (!want) { this.current = null; this.net.reset(); this.#clearAll(); return; }
    if (now - this.#netAt >= NET_EVERY) { this.#netAt = now; const { host, port } = this.ctx.target(); if (host) this.net.measure(host, port, now); }
    const o = this.obs.stats;
    const s = {
      t: now, cpu: this.cpu.read(), ram: Math.round((1 - os.freemem() / os.totalmem()) * 100), gpu: this.gpu.gpu, enc: this.gpu.enc,
      rtt: this.net.rtt, loss: this.net.loss, out: this.ctx.outKbps() || o?.kbps || 0, phone: this.ctx.phoneKbps(), backlog: this.ctx.backlog(), viewers: this.ctx.viewers(),
      obsDrop: o?.drop ?? null, obsRender: o?.render ?? null, obsEncode: o?.encode ?? null, obsFps: o?.fps ?? null,
    };
    this.current = s;
    this.history.push(s); if (this.history.length > KEEP) this.history.shift();
    if (!air) return this.#clearAll();
    const b = this.ctx.battery?.() ?? {};
    const flags = { ...s, obsGone: settings.obsWatch && this.obs.lost, twitchOff: this.ctx.twitchOff(now), battery: b.battery ?? null, charging: !!b.charging };
    for (const r of RULES) this.#judge(r, flags, now);
  }

  #judge(rule, s, now) {
    const a = (this.#alarms[rule.id] ??= { active: false, cond: false, since: now, at: 0 });
    const cond = a.active ? !rule.off(s) : !!rule.on(s);
    if (cond !== a.cond) { a.cond = cond; a.since = now; }
    if (!a.active && cond && now - a.since >= rule.hold) { a.active = true; a.at = now; this.#raise(rule.id, now); } else if (a.active && !cond && now - a.since >= RELEASE) { a.active = false; a.cond = false; a.since = now; this.#calm(rule.id); }
  }
  #raise(id, now) {
    const [text, hint] = ALERTS()[id];
    log('warn', `${text}. ${hint}`);
    if (now - (this.#pushed[id] ?? -Infinity) >= PUSH_AGAIN) { this.#pushed[id] = now; this.send(text, hint, { tag: 'warning' }); }
  }
  #calm(id) { log('ok', t`Wieder in Ordnung: ${ALERTS()[id][0]}`); }
  /** Stream ist aus: offene Warnungen gelten nicht mehr, gemeldet wird dabei nichts */
  #clearAll() { this.#alarms = {}; }
}
