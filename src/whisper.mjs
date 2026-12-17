// Untertitel für Shorts mit whisper.cpp, komplett auf diesem PC. Programm und Sprachmodell lädt Stream Relay
// erst, wenn jemand Untertitel einschaltet, und prüft beides über SHA-256.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { DATA } from './paths.mjs';
import { runFfmpeg } from './encoder.mjs';
import { log } from './log.mjs';
import { t } from './i18n.mjs';

const GH = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/';
const HF = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
export const ENGINES = {
  cpu: {
    zip: { url: `${GH}whisper-bin-x64.zip`, sha: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b', size: 9168428 },
    model: { url: `${HF}ggml-small-q8_0.bin`, sha: '49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f', size: 264464607 },
  },
  nvidia: {
    zip: { url: `${GH}whisper-bin-win-cuda-12.4.0-x64.zip`, sha: '34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039', size: 735571214 },
    model: { url: `${HF}ggml-large-v3-turbo-q5_0.bin`, sha: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2', size: 574041195 },
  },
};
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const run = (file, args, opts = {}) => new Promise((ok, no) => execFile(file, args, { windowsHide: true, maxBuffer: 8 << 20, ...opts }, (e, out, err) => (e ? no(new Error(String(err || e.message).trim().split('\n').pop())) : ok(out))));

function find(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = find(p, name); if (f) return f; } else if (e.name.toLowerCase() === name) return p;
  }
  return '';
}

export class Whisper {
  busy = ''; progress = 0; error = '';
  #abort = null;
  constructor({ dir = path.join(DATA, 'whisper'), fetcher = fetch } = {}) { Object.assign(this, { dir, fetcher }); }

  #paths(engine) { const d = path.join(this.dir, engine); return { d, model: path.join(d, 'model.bin'), exe: path.join(d, 'cli.txt') }; }
  /** Pfad zu whisper-cli.exe, wenn Programm und Modell vollständig da sind */
  ready(engine) {
    if (!ENGINES[engine]) return '';
    const p = this.#paths(engine);
    try { const exe = fs.readFileSync(p.exe, 'utf8').trim(); return fs.existsSync(exe) && fs.statSync(p.model).size === ENGINES[engine].model.size ? exe : ''; } catch { return ''; }
  }
  status(engine) {
    const e = ENGINES[engine];
    return { engine, ready: !!this.ready(engine), busy: this.busy, progress: this.progress, error: this.error, mb: e ? Math.round((e.zip.size + e.model.size) / 1e6) : 0 };
  }

  async #download(item, file, done, total) {
    const r = await this.fetcher(item.url, { signal: this.#abort.signal, redirect: 'follow' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const hash = crypto.createHash('sha256'), out = fs.createWriteStream(`${file}.part`);
    let got = 0;
    try {
      for await (const chunk of r.body) {
        hash.update(chunk); got += chunk.length;
        if (got > item.size) throw new Error(t`Datei ist größer als erwartet.`);
        if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
        this.progress = (done + got) / total;
      }
    } finally { await new Promise((ok) => out.end(ok)); }
    if (hash.digest('hex') !== item.sha) { fs.rmSync(`${file}.part`, { force: true }); throw new Error(t`Prüfsumme stimmt nicht. Download abgebrochen.`); }
    fs.renameSync(`${file}.part`, file);
  }

  /** Lädt Programm und Modell. Läuft im Hintergrund, Fortschritt über status(). */
  async install(engine) {
    const e = ENGINES[engine];
    if (!e) throw new Error(t`Unbekannte Variante`);
    if (this.busy) throw new Error(t`Es läuft schon ein Download.`);
    if (this.ready(engine)) return;
    const p = this.#paths(engine), total = e.zip.size + e.model.size;
    this.busy = engine; this.progress = 0; this.error = ''; this.#abort = new AbortController();
    log('info', t`Untertitel: Lade Whisper (${Math.round(total / 1e6)} MB)`);
    try {
      fs.mkdirSync(p.d, { recursive: true });
      const zip = path.join(p.d, 'whisper.zip'), bin = path.join(p.d, 'bin');
      await this.#download(e.zip, zip, 0, total);
      fs.rmSync(bin, { recursive: true, force: true }); fs.mkdirSync(bin);
      await run(TAR, ['-xf', zip, '-C', bin]);
      fs.rmSync(zip, { force: true });
      const exe = find(bin, 'whisper-cli.exe');
      if (!exe) throw new Error(t`whisper-cli.exe fehlt im Paket.`);
      if (!fs.existsSync(p.model) || fs.statSync(p.model).size !== e.model.size) await this.#download(e.model, p.model, e.zip.size, total);
      fs.writeFileSync(p.exe, exe);
      // Einmal kurz laufen lassen: Neue Grafikkarten übersetzt der NVIDIA-Treiber beim ersten Start (bis zu einer Minute)
      this.busy = `${engine}-warm`;
      await this.warm(engine).catch(() => { /* zeigt sich beim ersten Short */ });
      log('ok', t`Untertitel sind bereit`);
    } catch (x) {
      this.error = this.#abort.signal.aborted ? '' : x.message;
      if (this.error) log('warn', t`Untertitel: ${this.error}`);
    } finally { this.busy = ''; this.#abort = null; }
  }
  async warm(engine) {
    const wav = path.join(this.#paths(engine).d, 'leer.wav');
    try {
      await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '2', '-c:a', 'pcm_s16le', wav]);
      const exe = fs.readFileSync(this.#paths(engine).exe, 'utf8').trim();
      await run(exe, ['-m', this.#paths(engine).model, '-f', wav, '-l', 'de', '-np'], { cwd: path.dirname(exe), timeout: 5 * 60e3 });
    } finally { fs.rmSync(wav, { force: true }); }
  }
  cancel() { this.#abort?.abort(); }
  remove(engine) {
    if (!ENGINES[engine]) throw new Error(t`Unbekannte Variante`);
    if (this.busy.startsWith(engine)) throw new Error(t`Erst den Download abbrechen.`);
    fs.rmSync(this.#paths(engine).d, { recursive: true, force: true });
  }

  /** Erkennt die Sprache und schreibt Untertitel als SRT. Liefert false, wenn niemand spricht. */
  async transcribe(engine, video, srt) {
    const exe = this.ready(engine);
    if (!exe) throw new Error(t`Whisper ist noch nicht heruntergeladen.`);
    const base = srt.replace(/\.srt$/i, ''), wav = `${base}.wav`;
    try {
      await runFfmpeg(['-y', '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { low: true });
      // Kurze Zeilen für Hochformat, an Wortgrenzen getrennt
      await run(exe, ['-m', this.#paths(engine).model, '-f', wav, '-l', 'auto', '-osrt', '-of', base, '-ml', '32', '-sow', '-np'], { cwd: path.dirname(exe), timeout: 15 * 60e3 });
    } finally { fs.rmSync(wav, { force: true }); }
    return fs.existsSync(srt) && /-->/.test(fs.readFileSync(srt, 'utf8'));
  }
}
