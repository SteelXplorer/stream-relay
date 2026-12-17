import { spawn } from 'node:child_process';
import { FFMPEG } from './paths.mjs';
import { FLV_HEADER, encodeTag, isConfig, isKey, VIDEO, AUDIO } from './flv.mjs';
import { log, redact } from './log.mjs';
import { tr } from './i18n.mjs';

/** Hält die Verbindung zum Ziel und baut sie bei Abbruch selbst wieder auf. */
export class Output {
  state = 'off'; startedAt = 0; connectedAt = 0; reconnects = 0; error = ''; kbps = 0;
  #proc = null; #base = null; #retry = null; #tries = 0; #source = null; #bytes = 0; #lastBytes = 0;

  constructor(mixer, bitrate) {
    this.mixer = mixer; this.bitrate = bitrate;
    mixer.on('tag', (t, ts) => this.#write(t, ts));
    setInterval(() => {
      const instant = ((this.#bytes - this.#lastBytes) * 8) / 1000;
      this.#lastBytes = this.#bytes;
      this.kbps = this.state === 'live' ? Math.round(this.kbps ? this.kbps * 0.7 + instant * 0.3 : instant) : 0;
    }, 1000).unref();
  }
  get running() { return this.state !== 'off'; }
  /** Rückstau in Sekunden: wächst, wenn der Upload zu langsam ist. */
  get backlog() { return ((this.#proc?.stdin.writableLength || 0) * 8) / (this.bitrate() * 1000); }

  /** getUrl wird bei jedem Verbindungsaufbau neu gefragt. */
  start(getUrl) {
    if (this.running) return;
    this.#source = getUrl; this.startedAt = Date.now(); this.reconnects = 0; this.#tries = 0; this.error = '';
    this.#connect();
  }
  async #connect() {
    this.state = 'connecting';
    const source = this.#source;
    let url;
    try { url = await source(); } catch (e) {
      if (this.#source === source) this.#again(e.message);
      return;
    }
    if (this.#source !== source || this.#proc) return;
    const format = url.startsWith('srt:') ? ['-f', 'mpegts'] : ['-flvflags', 'no_duration_filesize', '-f', 'flv'];
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-fflags', '+nobuffer', '-analyzeduration', '500000',
      '-f', 'flv', '-i', 'pipe:0', '-map', '0:v', '-map', '0:a', '-c', 'copy', ...format, url], { windowsHide: true });
    this.#proc = p; this.#base = null;
    let err = '';
    p.stdin.on('error', () => { /* 'close' kümmert sich darum */ });
    p.stderr.on('data', (d) => { err = (err + redact(String(d).replaceAll(url, '***'))).slice(-800); });
    p.stdout.on('data', (d) => {
      if (this.state === 'connecting' && this.#proc === p && /out_time_us=[1-9]/.test(d)) {
        this.state = 'live'; this.connectedAt = Date.now(); this.error = ''; this.#tries = 0;
        log('ok', tr`Verbindung zum Ziel steht, Stream läuft`);
      }
    });
    p.on('error', (e) => { err = e.message; });
    p.on('close', () => {
      if (this.#proc !== p) return;
      this.#proc = null;
      this.#again(err.trim().split('\n').pop() || tr`Verbindung wurde getrennt`);
    });
  }
  #retryIn(ms) {
    this.state = 'connecting';
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => this.#connect(), ms);
  }
  #again(msg) {
    this.error = redact(msg); this.reconnects++;
    const wait = Math.min(30, 2 ** Math.min(++this.#tries, 5));
    log('error', tr`Ausgabe unterbrochen (${this.error}). Neuer Versuch in ${wait} s`);
    this.#retryIn(wait * 1000);
  }
  restart() {
    if (!this.running) return;
    this.#close();
    this.#retryIn(1500);
  }
  async stop() {
    this.state = 'off'; this.#source = null; this.error = ''; clearTimeout(this.#retry);
    await this.#close();
  }
  /** Beendet sauber, damit Twitch den Stream sofort als beendet erkennt. */
  #close() {
    const p = this.#proc;
    this.#proc = null;
    if (!p) return;
    return new Promise((ok) => {
      const t = setTimeout(() => p.kill(), 3000);
      p.on('close', () => { clearTimeout(t); ok(); });
      p.stdin.end();
    });
  }
  #write(t, ts) {
    const p = this.#proc;
    if (!p) return;
    if (this.#base === null) {
      const cfg = this.mixer.config;
      if (!isKey(t) || !cfg[VIDEO] || !cfg[AUDIO]) return;
      this.#base = ts;
      p.stdin.write(FLV_HEADER);
      p.stdin.write(encodeTag(cfg[VIDEO], 0));
      p.stdin.write(encodeTag(cfg[AUDIO], 0));
    }
    const b = encodeTag(t, ts - this.#base);
    if (!isConfig(t)) this.#bytes += b.length;
    p.stdin.write(b);
    if (this.backlog > 10) {
      log('error', tr`Upload ist zu langsam: über 10 s Rückstau. Verbindung wird neu aufgebaut, bitte die Bitrate senken.`);
      this.error = tr`Upload zu langsam, bitte Bitrate senken`; this.reconnects++;
      this.#proc = null; p.kill();
      this.#retryIn(2000);
    }
  }
}
