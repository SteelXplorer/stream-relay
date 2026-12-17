import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { CACHE, CLIPS, DATA, OWN } from './paths.mjs';
import { readJson, settings, writeJson } from './config.mjs';
import { makeStandby, normalize, profileId } from './encoder.mjs';
import { log } from './log.mjs';
import { FRAME_VERSION } from './frame.mjs';

const INDEX = path.join(DATA, 'clips.json');
const EXCLUDED = path.join(DATA, 'excluded.json');
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v|flv|ts)$/i;

/** Verwaltet Twitch-Clips und eigene Videos: laden, umwandeln, Reihenfolge. */
export class Library {
  items = []; standby = null; busy = ''; error = ''; syncedAt = 0;
  #bag = []; #lastId = null; #abort = null; #run = Promise.resolve();
  #excluded = new Set(readJson(EXCLUDED, []));

  constructor(twitch, onChange) { this.twitch = twitch; this.onChange = onChange; }

  get list() {
    return this.items.map(({ id, title, creator, views, duration, kind, ready, error }) =>
      ({ id, title, creator, views, duration, kind, ready: !!ready, error, excluded: this.#excluded.has(id) }));
  }
  /** Zufällige Reihenfolge; jeder Clip läuft einmal, bevor sich etwas wiederholt. */
  next() {
    const ready = this.items.filter((i) => i.ready && !this.#excluded.has(i.id));
    if (!ready.length || !settings.clips) return this.standby && { id: 'standby', title: 'Pausenbild', standby: true, path: this.standby };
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
    if (!this.items.some((i) => i.id === id)) throw new Error('Clip nicht gefunden.');
    if (on) this.#excluded.add(id); else this.#excluded.delete(id);
    writeJson(EXCLUDED, [...this.#excluded]);
    this.onChange();
  }
  markBroken(id, message) {
    const it = this.items.find((i) => i.id === id);
    if (it) { it.ready = null; it.error = message; }
  }

  async prepareStandby() {
    const file = path.join(CACHE, `standby-${profileId()}.flv`);
    if (!fs.existsSync(file)) { await makeStandby(`${file}.part`); fs.renameSync(`${file}.part`, file); }
    this.standby = file;
    this.onChange();
  }
  /** Bricht einen laufenden Abgleich ab und startet einen neuen. */
  sync({ fetchTwitch = true } = {}) {
    this.#abort?.abort();
    const ac = (this.#abort = new AbortController());
    this.#run = this.#run.then(() => (ac.signal.aborted ? null : this.#sync(ac.signal, fetchTwitch))).catch((e) => {
      if (!ac.signal.aborted) { this.error = e.message; log('error', `Clips: ${e.message}`); }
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
      this.busy = 'Frage Clips bei Twitch ab';
      try {
        twitch = { user: user.id, clips: (await this.twitch.clips({ count: settings.clipCount, days: settings.clipDays, skip: new Set() }))
          .map((c) => ({ id: c.id, title: c.title, creator: c.creator_name, views: c.view_count, duration: c.duration, createdAt: c.created_at })) };
        await this.#download(twitch.clips, signal);
        writeJson(INDEX, twitch);
        this.syncedAt = Date.now();
      } catch (e) {
        if (signal.aborted) throw e;
        this.error = e.message; log('error', `Clips laden: ${e.message}`); // mit vorhandenen Dateien weitermachen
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
      it.frame = settings.clipFrame && it.kind === 'twitch' ? { title: it.title, creator: it.creator, createdAt: it.createdAt } : null;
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
      this.busy = `Bereite Video ${n + 1} von ${todo.length} vor`;
      const part = `${it.cache}.part`;
      try {
        await normalize(it.file, part, signal, it.frame);
        fs.renameSync(part, it.cache);
        it.ready = it.cache;
        this.onChange();
      } catch (e) {
        if (signal.aborted) return;
        it.error = e.message; log('warn', `„${it.title}“ übersprungen: ${e.message}`);
      }
    }
    this.#cleanup(new Set([this.standby, ...items.map((i) => i.cache), ...(settings.clipSource === 'own' ? [] : items.map((i) => i.file))]));
    if (todo.length) log('ok', `${items.filter((i) => i.ready).length} Videos sind sendebereit`);
  }

  async #download(clips, signal) {
    const missing = clips.filter((c) => !fs.existsSync(path.join(CLIPS, `${c.id}.mp4`)));
    if (!missing.length) return;
    const urls = await this.twitch.clipDownloads(missing.map((c) => c.id));
    for (const [n, c] of missing.entries()) {
      const url = urls.get(c.id);
      if (!url?.startsWith('https://')) { log('warn', `Clip „${c.title}“ ist nicht herunterladbar`); continue; }
      this.busy = `Lade Clip ${n + 1} von ${missing.length}`;
      const file = path.join(CLIPS, `${c.id}.mp4`);
      try {
        const r = await fetch(url, { signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(`${file}.part`), { signal });
        fs.renameSync(`${file}.part`, file);
      } catch (e) {
        if (signal.aborted) throw e;
        log('warn', `Clip „${c.title}“: ${e.message}`);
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
