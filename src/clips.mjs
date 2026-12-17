import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { CACHE, CLIPS, DATA, OWN, STANDBY } from './paths.mjs';
import { readJson, settings, writeJson } from './config.mjs';
import { makeStandby, normalize, probe, profileId, runFfmpeg } from './encoder.mjs';
import { lang, t } from './i18n.mjs';
import { log } from './log.mjs';
import { FRAME_VERSION } from './frame.mjs';

const INDEX = path.join(DATA, 'clips.json');
const EXCLUDED = path.join(DATA, 'excluded.json');
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v|flv|ts)$/i;

export const OWN_IMAGE = path.join(STANDBY, 'eigenes.png');
const isImage = (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) || b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP');

/** Verwaltet Twitch-Clips und eigene Videos: laden, umwandeln, Reihenfolge. */
export class Library {
  items = []; standby = null; busy = ''; error = ''; syncedAt = 0;
  #bag = []; #lastId = null; #abort = null; #run = Promise.resolve(); #standbyRun = Promise.resolve();
  #excluded = new Set(readJson(EXCLUDED, []));

  constructor(twitch, onChange) { this.twitch = twitch; this.onChange = onChange; }

  get list() {
    return this.items.map(({ id, title, creator, views, duration, kind, ready, error }) =>
      ({ id, title, creator, views, duration, kind, ready: !!ready, error, excluded: this.#excluded.has(id) }));
  }
  /** Zufällige Reihenfolge; jeder Clip läuft einmal, bevor sich etwas wiederholt. */
  next() {
    const ready = this.items.filter((i) => i.ready && !this.#excluded.has(i.id));
    if (!ready.length || !settings.clips) return this.standby && { id: 'standby', title: t`Pausenbild`, standby: true, path: this.standby };
    const pick = (bag) => { while (bag.length) { const hit = ready.find((i) => i.id === bag[0]); bag.shift(); if (hit) return hit; } };
    let it = pick(this.#bag);
    if (!it) {
      this.#bag = ready.map((i) => i.id);
      for (let i = this.#bag.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [this.#bag[i], this.#bag[j]] = [this.#bag[j], this.#bag[i]]; }
      if (this.#bag.length > 1 && this.#bag[0] === this.#lastId) this.#bag.push(this.#bag.shift());
      it = pick(this.#bag);
    }
    this.#lastId = it.id;
    return { id: it.id, title: it.title, creator: it.creator, path: it.ready };
  }
  setExcluded(id, on) {
    if (!this.items.some((i) => i.id === id)) throw new Error(t`Clip nicht gefunden.`);
    if (on) this.#excluded.add(id); else this.#excluded.delete(id);
    writeJson(EXCLUDED, [...this.#excluded]);
    this.onChange();
  }
  markBroken(id, message) {
    const it = this.items.find((i) => i.id === id);
    if (it) { it.ready = null; it.error = message; }
  }

  get ownStandby() { return fs.statSync(OWN_IMAGE, { throwIfNoEntry: false })?.mtimeMs ?? 0; }
  /** Nacheinander, damit schnelle Änderungen sich nicht überholen. */
  prepareStandby() { return (this.#standbyRun = this.#standbyRun.catch(() => {}).then(() => this.#standby())); }
  async #standby() {
    const image = settings.standbyImage === 'own' && this.ownStandby ? OWN_IMAGE : null;
    const avatar = settings.standbyImage === 'profile' ? await this.#avatar() : null;
    const text = settings.standbyText || t`Gleich geht es weiter`;
    const stamp = [image, avatar].map((f) => (f ? fs.statSync(f).mtimeMs : 0));
    const look = crypto.createHash('sha1').update(JSON.stringify([2, text, stamp])).digest('hex').slice(0, 10);
    const file = path.join(CACHE, `standby-${look}-${profileId()}.flv`);
    if (!fs.existsSync(file)) { await makeStandby(`${file}.part`, { image, avatar, text }); fs.renameSync(`${file}.part`, file); }
    this.standby = file;
    this.onChange();
  }
  /** Profilbild von Twitch, wird nur neu geladen, wenn es sich geändert hat. */
  async #avatar() {
    const url = this.twitch.user?.avatar;
    if (!url?.startsWith('https://static-cdn.jtvnw.net/')) return null;
    const file = path.join(STANDBY, `profil-${crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)}`);
    if (fs.existsSync(file)) return file;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000) }), b = Buffer.from(await r.arrayBuffer());
      if (!r.ok || b.length > 5e6 || !isImage(b)) return null;
      for (const f of fs.readdirSync(STANDBY)) if (f.startsWith('profil-')) fs.rmSync(path.join(STANDBY, f));
      fs.writeFileSync(file, b);
      return file;
    } catch { return null; }
  }
  /** Eigenes Bild: wird neu gespeichert, damit nur echte Bilddaten übrig bleiben. */
  async setStandbyImage(data) {
    if (!isImage(data)) throw new Error(t`Bitte ein Bild als PNG, JPG oder WebP auswählen.`);
    const raw = path.join(STANDBY, 'neu.tmp'), png = path.join(STANDBY, 'neu.png');
    try {
      fs.writeFileSync(raw, data);
      const p = await probe(raw);
      if (!(p.width <= 10000 && p.height <= 10000)) throw new Error(t`Das Bild ist zu groß.`);
      await runFfmpeg(['-y', '-i', raw, '-frames:v', '1', '-update', '1', '-map_metadata', '-1', '-vf', "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease,format=rgb24", png]);
      fs.renameSync(png, OWN_IMAGE);
    } finally { fs.rmSync(raw, { force: true }); fs.rmSync(png, { force: true }); }
  }
  /** Bricht einen laufenden Abgleich ab und startet einen neuen. */
  sync({ fetchTwitch = true } = {}) {
    this.#abort?.abort();
    const ac = (this.#abort = new AbortController());
    this.#run = this.#run.then(() => (ac.signal.aborted ? null : this.#sync(ac.signal, fetchTwitch))).catch((e) => {
      if (!ac.signal.aborted) { this.error = e.message; log('error', t`Clips: ${e.message}`); }
    }).finally(() => { if (this.#abort === ac) this.busy = ''; });
    return this.#run;
  }

  async #sync(signal, fetchTwitch) {
    this.error = '';
    let twitch = readJson(INDEX, { user: null, clips: [] });
    const user = this.twitch.user;
    if (settings.clipSource === 'own') twitch = { clips: [] };
    else if (user && twitch.user !== user.id) twitch = { user: user.id, clips: [] };
    if (settings.clipSource !== 'own' && user && fetchTwitch) {
      this.busy = t`Frage Clips bei Twitch ab`;
      try {
        twitch = { user: user.id, clips: (await this.twitch.clips({ count: settings.clipCount, days: settings.clipDays, skip: new Set() }))
          .map((c) => ({ id: c.id, title: c.title, creator: c.creator_name, views: c.view_count, duration: c.duration, createdAt: c.created_at })) };
        await this.#download(twitch.clips, signal);
        writeJson(INDEX, twitch);
        this.syncedAt = Date.now();
      } catch (e) {
        if (signal.aborted) throw e;
        this.error = e.message; log('error', t`Clips laden: ${e.message}`); // mit vorhandenen Dateien weitermachen
      }
    }
    if (signal.aborted) return;
    const found = twitch.clips.map((c) => ({ ...c, kind: 'twitch', file: path.join(CLIPS, `${c.id}.mp4`) }));
    if (settings.clipSource !== 'twitch') {
      for (const n of fs.readdirSync(OWN).filter((f) => VIDEO_EXT.test(f)).sort()) {
        found.push({ id: `own:${n}`, title: n.replace(VIDEO_EXT, ''), kind: 'own', file: path.join(OWN, n) });
      }
    }
    const profile = profileId();
    const items = [];
    for (const it of found) {
      const st = fs.statSync(it.file, { throwIfNoEntry: false });
      if (!st) continue;
      it.frame = settings.clipFrame && it.kind === 'twitch' ? { title: it.title, creator: it.creator, createdAt: it.createdAt, ...(lang() !== 'de' && { lang: lang() }) } : null;
      const look = it.frame ? `|${FRAME_VERSION}|${JSON.stringify(it.frame)}` : '';
      const hash = crypto.createHash('sha1').update(`${it.id}|${st.size}|${st.mtimeMs}${look}`).digest('hex').slice(0, 16);
      it.cache = path.join(CACHE, `${hash}-${profile}.flv`);
      it.ready = fs.existsSync(it.cache) ? it.cache : null;
      items.push(it);
    }
    this.items = items;
    this.onChange();

    const todo = items.filter((i) => !i.ready);
    for (const [n, it] of todo.entries()) {
      this.busy = t`Bereite Video ${n + 1} von ${todo.length} vor`;
      const part = `${it.cache}.part`;
      try {
        await normalize(it.file, part, signal, it.frame);
        fs.renameSync(part, it.cache);
        it.ready = it.cache;
        this.onChange();
      } catch (e) {
        if (signal.aborted) return;
        it.error = e.message; log('warn', t`„${it.title}“ übersprungen: ${e.message}`);
      }
    }
    this.#cleanup(new Set([this.standby, ...items.map((i) => i.cache), ...(settings.clipSource === 'own' ? [] : items.map((i) => i.file))]));
    if (todo.length) log('ok', t`${items.filter((i) => i.ready).length} Videos sind sendebereit`);
  }

  async #download(clips, signal) {
    const missing = clips.filter((c) => !fs.existsSync(path.join(CLIPS, `${c.id}.mp4`)));
    if (!missing.length) return;
    const urls = await this.twitch.clipDownloads(missing.map((c) => c.id));
    for (const [n, c] of missing.entries()) {
      const url = urls.get(c.id);
      if (!url?.startsWith('https://')) { log('warn', t`Clip „${c.title}“ ist nicht herunterladbar`); continue; }
      this.busy = t`Lade Clip ${n + 1} von ${missing.length}`;
      const file = path.join(CLIPS, `${c.id}.mp4`);
      try {
        const r = await fetch(url, { signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(`${file}.part`), { signal });
        fs.renameSync(`${file}.part`, file);
      } catch (e) {
        if (signal.aborted) throw e;
        log('warn', t`Clip „${c.title}“: ${e.message}`);
      }
    }
  }
  #cleanup(keep) {
    const dirs = settings.clipSource === 'own' ? [CACHE] : [CACHE, CLIPS];
    for (const dir of dirs) for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (!keep.has(full)) try { fs.rmSync(full); } catch { /* wird gerade abgespielt */ }
    }
  }
}
