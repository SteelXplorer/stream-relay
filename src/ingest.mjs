import { spawn } from 'node:child_process';
import path from 'node:path';
import { DATA, FFMPEG, MEDIAMTX } from './paths.mjs';
import { BIND, PORTS, settings, writeJson } from './config.mjs';
import { FlvParser } from './flv.mjs';
import { outputArgs, probe, SILENCE, toBt709 } from './encoder.mjs';
import { hide, log, redact } from './log.mjs';
import { SignalWatch } from './signal.mjs';
import { explainReject } from './reject.mjs';
import { tr } from './i18n.mjs';

/** Betreibt MediaMTX (Empfang per SRT/RTMP) und wandelt das Handy-Signal ins Sendeformat. */
export class Ingest {
  info = { connected: false };
  serverError = tr`Empfang startet ...`;
  /** Letztes Gerät, das den Netzwerktest geschafft hat */
  reached = null;
  /** Letzter abgewiesener Versuch, damit man Tippfehler in der Handy-App findet */
  rejected = null;
  #signal = new SignalWatch(); #color = { key: '', filter: '' };
  #mtx = null; #ff = null; #ffAt = 0; #stopping = false; #prev = null; #busy = false; #lastErr = '';

  constructor(mixer) { this.mixer = mixer; }
  get path() { return `live/${settings.ingestKey}`; }

  start() {
    this.#spawnServer();
    this.timer = setInterval(() => this.#poll(), 1000);
  }
  stop() { this.#stopping = true; clearInterval(this.timer); this.restartLive(); this.#mtx?.kill(); }
  /** Beendet den Server; der 'close'-Handler startet ihn mit neuem Schlüssel neu. */
  restartServer() { this.restartLive(); this.#mtx?.kill(); }
  restartLive() { const p = this.#ff; this.#ff = null; p?.kill(); }

  #spawnServer() {
    hide(settings.ingestKey);
    const file = path.join(DATA, 'mediamtx.yml'); // JSON ist gültiges YAML
    writeJson(file, {
      logLevel: 'info', logDestinations: ['stdout'],
      api: true, apiAddress: `127.0.0.1:${PORTS.api}`,
      rtsp: true, rtspAddress: `127.0.0.1:${PORTS.rtsp}`, rtspTransports: ['tcp'],
      rtmp: true, rtmpAddress: `${BIND}:${PORTS.rtmp}`,
      srt: true, srtAddress: `${BIND}:${PORTS.srt}`,
      hls: false, webrtc: false, moq: false, metrics: false, pprof: false, playback: false,
      authMethod: 'internal',
      authInternalUsers: [
        { user: 'any', pass: '', ips: [], permissions: [{ action: 'publish', path: this.path }] },
        { user: 'any', pass: '', ips: ['127.0.0.1', '::1'], permissions: [{ action: 'read', path: this.path }, { action: 'api' }] },
      ],
      paths: { [this.path]: {} },
    });
    const p = spawn(MEDIAMTX, [file], { windowsHide: true, cwd: DATA });
    this.#mtx = p; this.#lastErr = '';
    const onData = (d) => {
      for (const l of String(d).split('\n')) {
        const m = /\b(WAR|ERR)\b\s+(.*)/.exec(l);
        const no = explainReject(l.trimEnd(), settings.ingestKey);
        if (no) this.#reject(no);
        if (m) { this.#lastErr = m[2]; log(m[1] === 'ERR' ? 'error' : 'warn', tr`Empfang: ${m[2]}`); }
      }
    };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
    p.on('error', (e) => { this.#lastErr = e.message; });
    p.on('close', () => {
      this.info = { connected: false };
      if (this.#stopping) return;
      this.serverError = this.#lastErr || tr`Empfangsserver startet neu`;
      setTimeout(() => !this.#stopping && this.#spawnServer(), 1500);
    });
  }

  #reject({ ip, protocol, text, reach }) {
    if (reach) {
      if (Date.now() - (this.reached?.time ?? 0) > 10e3) log('ok', tr`Netzwerktest: ${ip} erreicht diesen PC`);
      this.reached = { ip, time: Date.now() };
      return;
    }
    const old = this.rejected, now = Date.now();
    this.rejected = { ip, protocol, text: redact(text), time: now };
    // Apps versuchen es im Sekundentakt: denselben Fehler nur einmal pro Minute melden
    if (old?.text === this.rejected.text && now - this.loggedAt < 60e3) return;
    this.loggedAt = now;
    log('warn', tr`Handy ${ip} abgewiesen (${protocol}): ${text}`);
  }
  async #api(p) {
    const r = await fetch(`http://127.0.0.1:${PORTS.api}/v3/${p}`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  async #poll() {
    if (this.#busy) return;
    this.#busy = true;
    try {
      const p = (await this.#api('paths/list')).items.find((x) => x.name === this.path);
      this.serverError = '';
      if (!p?.ready) {
        if (this.info.connected) log('warn', tr`Handy hat die Verbindung beendet`);
        this.info = { connected: false }; this.#prev = null; this.restartLive(); this.mixer.liveLost();
        this.#signal.reset(); this.mixer.weak = false;
        return;
      }
      const bytes = p.inboundBytes ?? p.bytesReceived ?? 0, now = Date.now();
      const isSrt = p.source?.type?.startsWith('srt');
      this.rejected = null;
      if (!this.info.connected) log('ok', tr`Handy verbunden über ${isSrt ? 'SRT' : 'RTMP'} (${(p.tracks || []).join(', ')})`);
      const info = {
        connected: true, protocol: isSrt ? 'SRT' : 'RTMP', tracks: p.tracks || [], since: Date.parse(p.readyTime) || now,
        kbps: this.#prev ? Math.max(0, Math.round(((bytes - this.#prev.bytes) * 8) / (now - this.#prev.now))) : 0,
      };
      this.#prev = { bytes, now };
      this.mixer.weak = info.weak = this.#signal.push(bytes, now, settings.minPhoneKbps);
      if (isSrt) {
        const c = await this.#api(`srtconns/get/${p.source.id}`).catch(() => null);
        if (c) {
          info.rtt = Math.round(c.msRTT ?? 0);
          const got = c.packetsReceived ?? 0, lost = c.packetsReceivedLoss ?? 0;
          info.loss = got + lost ? Number(((lost / (got + lost)) * 100).toFixed(2)) : 0;
        }
      }
      this.info = info;
      if (!this.#ff && now - this.#ffAt > 1500) { await this.#findColor(info); this.#spawnLive(info.tracks); }
    } catch {
      this.info = { connected: false };
      this.serverError ||= tr`Empfangsserver antwortet nicht`;
    } finally { this.#busy = false; }
  }

  /** Farbraum des Handys einmal je Signalart bestimmen, damit Wiederverbinden schnell bleibt. */
  async #findColor({ protocol, tracks }) {
    const key = `${protocol}|${tracks}`;
    if (this.#color.key === key) return;
    const p = await probe(`rtsp://127.0.0.1:${PORTS.rtsp}/${this.path}`, ['-rtsp_transport', 'tcp', '-timeout', '4000000', '-analyzeduration', '1500000']).catch(() => null);
    this.#color = { key: p?.video ? key : '', filter: toBt709(p ?? {}) };
  }
  #spawnLive(tracks) {
    const audio = tracks.some((t) => /audio|opus|aac|mp3|g711|lpcm|ac-?3/i.test(t));
    this.#ffAt = Date.now();
    this.mixer.liveReset();
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', '+nobuffer+genpts', '-rtsp_transport', 'tcp', '-timeout', '10000000',
      '-analyzeduration', '2000000', '-i', `rtsp://127.0.0.1:${PORTS.rtsp}/${this.path}`, ...(audio ? [] : SILENCE),
      '-map', '0:v:0', '-map', audio ? '0:a:0' : '1:a:0', ...(audio ? [] : ['-shortest']), ...outputArgs(this.#color.filter), '-flush_packets', '1', 'pipe:1'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.#ff = p;
    const parser = new FlvParser((t) => { if (this.#ff === p) this.mixer.pushLive(t); });
    let err = '';
    p.stdout.on('data', (d) => { try { parser.push(d); } catch (e) { err = e.message; p.kill(); } });
    p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    p.on('error', (e) => { err = e.message; });
    p.on('close', (code) => {
      if (this.#ff !== p) return;
      this.#ff = null;
      if (code && this.info.connected) log('warn', tr`Umwandlung des Handy-Bilds startet neu: ${err.trim().split('\n').pop()}`);
    });
  }
}
