// Nimmt auf, was an das Ziel geht. Es wird nur umverpackt, nicht neu kodiert, das kostet kaum Rechenzeit.
// Während des Streams entsteht eine MKV-Datei: Sie bleibt auch nach einem Absturz abspielbar. Danach wird sie zu MP4.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FFMPEG } from './paths.mjs';
import { settings } from './config.mjs';
import { AUDIO, encodeTag, FLV_HEADER, isConfig, isKey, VIDEO } from './flv.mjs';
import { runFfmpeg } from './encoder.mjs';
import { log } from './log.mjs';
import { t } from './i18n.mjs';

const MIN_FREE = 2e9;
const OWN_FILE = /^Stream Relay \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\.mkv$/;
export const recordDir = () => settings.recordDir || path.join(os.homedir(), 'Videos', 'Stream Relay');
export const defaultRecordDir = () => path.join(os.homedir(), 'Videos', 'Stream Relay');

/** Wirft eine verständliche Meldung, wenn dort nicht gespeichert werden kann. */
export function checkDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.stream-relay-${process.pid}`);
    fs.writeFileSync(probe, ''); fs.rmSync(probe);
  } catch { throw new Error(t`In diesem Ordner lässt sich nicht speichern.`); }
}

export class Recorder {
  since = 0; error = ''; converting = false;
  #on = false; #cur = null; #disk = null; #queue = Promise.resolve();

  constructor(mixer, onFail = () => {}) { this.mixer = mixer; this.onFail = onFail; mixer.on('tag', (tag, ts) => this.#write(tag, ts)); }
  get active() { return this.#on; }
  get status() { return { active: this.#on, since: this.since, error: this.error, converting: this.converting, dir: recordDir() }; }

  start() {
    if (this.#on) return;
    this.error = '';
    try { checkDir(recordDir()); if (this.#free() < MIN_FREE) throw new Error(t`Auf dem Laufwerk ist zu wenig Platz.`); } catch (e) { return this.#fail(e.message); }
    this.#on = true; this.since = Date.now();
    this.#disk = setInterval(() => { if (this.#free() < MIN_FREE) this.#fail(t`Auf dem Laufwerk ist zu wenig Platz.`); }, 15e3);
    log('ok', t`Aufnahme läuft`);
  }
  /** Schließt die Datei. Das Umwandeln in MP4 läuft danach im Hintergrund weiter. */
  stop() {
    if (!this.#on) return Promise.resolve();
    this.#on = false; clearInterval(this.#disk);
    return this.#close();
  }
  #fail(message) {
    this.error = message; log('error', t`Aufnahme beendet: ${message}`);
    this.stop(); this.onFail(message);
  }
  #free() { try { const s = fs.statfsSync(recordDir()); return s.bavail * s.bsize; } catch { return 0; } }

  #open() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const name = `Stream Relay ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
    const file = path.join(recordDir(), `${name}.mkv`);
    const proc = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'flv', '-i', 'pipe:0', '-map', '0:v', '-map', '0:a', '-c', 'copy', '-f', 'matroska', file], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    const cur = { proc, file, base: null, closing: false, err: '' };
    proc.stdin.on('error', () => { /* 'close' kümmert sich darum */ });
    proc.stderr.on('data', (x) => { cur.err = (cur.err + x).slice(-500); });
    proc.on('error', (e) => { cur.err = e.message; });
    cur.done = new Promise((ok) => proc.on('close', () => {
      ok();
      if (!cur.closing) { this.#cur = null; this.#fail(cur.err.trim().split('\n').pop() || t`Die Datei ließ sich nicht schreiben.`); }
    }));
    return cur;
  }
  #close() {
    const cur = this.#cur;
    this.#cur = null;
    if (!cur) return Promise.resolve();
    cur.closing = true; cur.proc.stdin.end();
    const kill = setTimeout(() => cur.proc.kill(), 8000);
    return cur.done.then(() => { clearTimeout(kill); this.#convert(cur.file); });
  }
  #write(tag, ts) {
    if (!this.#on) return;
    // Neues Bildformat mitten im Stream: Dafür beginnt eine neue Datei
    if (this.#cur?.base != null && isConfig(tag)) { this.#close(); return; }
    if (!this.#cur || this.#cur.base === null) {
      const cfg = this.mixer.config;
      if (!isKey(tag) || !cfg[VIDEO] || !cfg[AUDIO]) return;
      this.#cur ??= this.#open();
      this.#cur.base = ts;
      const { stdin } = this.#cur.proc;
      stdin.write(FLV_HEADER); stdin.write(encodeTag(cfg[VIDEO], 0)); stdin.write(encodeTag(cfg[AUDIO], 0));
    }
    const { proc, base } = this.#cur;
    if (proc.stdin.writableLength > 6e7) return this.#fail(t`Das Laufwerk ist zu langsam.`);
    proc.stdin.write(encodeTag(tag, ts - base));
  }

  #convert(file) {
    this.#queue = this.#queue.then(async () => {
      const part = file.replace(/\.mkv$/, '.part'), mp4 = file.replace(/\.mkv$/, '.mp4');
      const size = fs.statSync(file, { throwIfNoEntry: false })?.size;
      if (!size) { fs.rmSync(file, { force: true }); return; }
      if (this.#free() < size + 5e8) { log('warn', t`Zu wenig Platz für das Umwandeln. Die Aufnahme bleibt als MKV-Datei liegen.`); return; }
      this.converting = true;
      try {
        await runFfmpeg(['-y', '-i', file, '-map', '0', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', part], { low: true });
        fs.renameSync(part, mp4); fs.rmSync(file);
        log('ok', t`Aufnahme gespeichert: ${path.basename(mp4)}`);
      } catch (e) { fs.rmSync(part, { force: true }); log('warn', t`Die Aufnahme bleibt als MKV-Datei liegen: ${e.message}`); } finally { this.converting = false; }
    }).catch((e) => log('warn', e.message));
    return this.#queue;
  }
  /** Nach einem Absturz oder schnellen Beenden liegt die MKV-Datei noch da. */
  finishOld() {
    let files = [];
    try { files = fs.readdirSync(recordDir()).filter((f) => OWN_FILE.test(f)); } catch { /* noch nie aufgenommen */ }
    for (const f of files) this.#convert(path.join(recordDir(), f));
  }
}
