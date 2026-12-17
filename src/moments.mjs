// Momente: sichert die letzten 30 Sekunden des Streams und 10 Sekunden danach als Video.
// Auslöser sind der Knopf im Dashboard, !clip im Chat oder ein plötzlicher Ansturm im Chat.
// Auf Wunsch entsteht zusätzlich ein Twitch-Clip und ein Hochformat-Video für TikTok, Reels und Shorts.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA, FFMPEG } from './paths.mjs';
import { readJson, settings, writeJson } from './config.mjs';
import { AUDIO, encodeTag, FLV_HEADER, isConfig, isKey, VIDEO } from './flv.mjs';
import { probe, runFfmpeg } from './encoder.mjs';
import { recordDir } from './record.mjs';
import { log } from './log.mjs';
import { t } from './i18n.mjs';

export const BEFORE = 30e3, AFTER = 10e3;
const KEEP = 60, COOLDOWN = 15e3;

// --- Hype im Chat ----------------------------------------------------------------------------------------------
const LEVELS = { low: { min: 25, factor: 4, people: 6 }, mid: { min: 15, factor: 3, people: 4 }, high: { min: 8, factor: 2, people: 3 } };
const WINDOW = 10e3, BASE = 300e3, PAUSE = 90e3;
const FUNNY = /(^|\s)(kekw|lulw?|omegalul|lol|lmao|xd|pog\w*|w|omg|wtf|haha\w*)(?=$|\s|[!?.])/i;
/** Wie stark eine Nachricht zählt: Lachen, Emotes und „clip it“ zählen mehr. */
export function weight(e) {
  const text = (e?.message?.text ?? '').trim();
  if (/^(!clip|clip (it|that|das))\b/i.test(text)) return 3;
  // Normale Nachrichten zählen nicht: Begrüßungen nach einem Raid oder viele Fragen sind kein Moment
  return FUNNY.test(text) || (e?.message?.fragments ?? []).some((f) => f.type === 'emote') ? 2 : 0;
}
/** Vergleicht die letzten 10 Sekunden Chat mit den 5 Minuten davor. */
export class Hype {
  #msgs = []; #last = -Infinity;
  /** Liefert die Zahl der Nachrichten, wenn ein Moment fällig ist, sonst 0 */
  push(e, now, level) {
    const w = weight(e);
    if (w) this.#msgs.push({ now, who: e.chatter_user_id, w });
    while (this.#msgs.length && now - this.#msgs[0].now > BASE + WINDOW) this.#msgs.shift();
    const L = LEVELS[level];
    if (!w || !L || now - this.#last < PAUSE) return 0;
    const recent = this.#msgs.filter((m) => now - m.now <= WINDOW), older = this.#msgs.filter((m) => now - m.now > WINDOW);
    const score = recent.reduce((a, m) => a + m.w, 0), people = new Set(recent.map((m) => m.who)).size;
    // Kurz nach dem Start gilt mindestens eine Minute als Vergleich, sonst wäre jede erste Nachricht ein Ansturm
    const span = older.length ? Math.max(60e3, now - WINDOW - older[0].now) : 60e3;
    const usual = (older.reduce((a, m) => a + m.w, 0) / span) * WINDOW;
    if (score < Math.max(L.min, usual * L.factor) || people < L.people) return 0;
    this.#last = now;
    return recent.length;
  }
  reset() { this.#msgs = []; }
}

// --- Hochformat --------------------------------------------------------------------------------------------------
const LAYOUTS = {
  // Ganzes Bild in der Mitte, oben und unten dasselbe Bild vergrößert und unscharf
  blur: '[0:v]split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2,eq=brightness=-0.08[bg];[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[v]',
  crop: '[0:v]scale=-2:1920,crop=1080:1920,setsar=1,format=yuv420p[v]',
};
// Große, gut lesbare Untertitel im unteren Drittel (Maße bezogen auf 288 Zeilen Höhe)
const SUB_STYLE = 'FontName=Arial,FontSize=13,Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginV=62';
/** subs: SRT-Datei, wird eingebrannt. ffmpeg läuft dafür in ihrem Ordner, weil Pfade im Filter schwer zu maskieren sind. */
export function makeShort(input, output, layout = 'blur', subs = '') {
  const graph = (LAYOUTS[layout] ?? LAYOUTS.blur) + (subs ? `;[v]subtitles=${path.basename(subs)}:force_style='${SUB_STYLE}'[s]` : '');
  return runFfmpeg(['-y', '-i', input, '-filter_complex', graph, '-map', subs ? '[s]' : '[v]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-f', 'mp4', output], { low: true, cwd: subs ? path.dirname(subs) : undefined });
}

const p2 = (n) => String(n).padStart(2, '0');
const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`; };

/** Schreibt FLV-Daten ohne neu zu kodieren in eine MP4-Datei. */
function writeMp4(tags, cfg, file) {
  return new Promise((ok, no) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'flv', '-i', 'pipe:0', '-map', '0:v', '-map', '0:a', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', file], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-800); });
    p.stdin.on('error', () => {});
    p.on('error', no);
    p.on('close', (c) => (c === 0 ? ok() : no(new Error(err.trim().split('\n').pop() || `ffmpeg ${c}`))));
    const base = tags[0].ts;
    p.stdin.end(Buffer.concat([FLV_HEADER, encodeTag(cfg[VIDEO], 0), encodeTag(cfg[AUDIO], 0), ...tags.map((x) => encodeTag(x.tag, x.ts - base))]));
  });
}

export class Moments {
  list = [];
  #tags = []; #onAir = false; #hype = new Hype(); #lastAt = 0; #pending = []; #queue = Promise.resolve(); #jobs = new Map();

  /** clip(): erstellt den Twitch-Clip und liefert { url } oder null, wenn keiner gewünscht ist */
  constructor({ mixer, clip = async () => null, file = path.join(DATA, 'momente.json'), dir = () => path.join(recordDir(), 'Momente'), thumbs = path.join(DATA, 'vorschau'), subtitles = async () => '', onChange = () => {} }) {
    Object.assign(this, { mixer, clip, file, dir, thumbs, subtitles, onChange });
    const l = readJson(file, []);
    this.list = (Array.isArray(l) ? l : []).filter((m) => m && typeof m.id === 'string').map((m) => ({
      ...m, state: m.state === 'saving' ? 'error' : m.state, error: m.state === 'saving' ? t`Wurde nicht fertig gespeichert.` : m.error, shortState: '',
    }));
    mixer.on('tag', (tag, ts) => this.#keep(tag, ts));
  }
  get status() {
    return this.list.map(({ id, at, reason, by, count, state, seconds, error, clipUrl, clipError, short, shortState, thumb }) =>
      ({ id, at, reason, by, count, state, seconds, error, clipUrl, clipError, short: !!short, shortState, thumb: !!thumb }));
  }
  get canCapture() { return settings.moments && this.#onAir && this.#tags.length > 0; }

  /** Einmal pro Sekunde: wird gerade gesendet? Endet der Stream, werden offene Momente sofort fertig. */
  setOnAir(on) {
    if (on === this.#onAir) return;
    if (!on) { for (const p of this.#pending.splice(0)) { clearTimeout(p.timer); this.#cut(p.m, p.mark); } this.#tags = []; this.#hype.reset(); }
    this.#onAir = on;
  }
  #keep(tag, ts) {
    if (!this.#onAir || !settings.moments) { if (this.#tags.length) this.#tags = []; return; }
    if (isConfig(tag)) { this.#tags = []; return; } // neues Bildformat: ab hier neu sammeln
    this.#tags.push({ tag, ts });
    const limit = ts - BEFORE - AFTER - 5000;
    let n = 0; while (n < this.#tags.length && this.#tags[n].ts < limit) n++;
    if (n) this.#tags.splice(0, n);
  }

  /** Jede Chat-Nachricht. Löst bei einem Ansturm einen Moment aus. */
  chat(e, now = Date.now()) {
    if (!settings.moments || !this.#onAir || e.chatter_user_id === e.broadcaster_user_id) return;
    const count = this.#hype.push(e, now, settings.hype);
    if (count) try { this.capture('hype', { count }); } catch { /* gerade schon ein Moment */ }
  }

  /** reason: 'button', 'chat' oder 'hype'. Liefert den neuen Eintrag. */
  capture(reason, { by = '', count = 0 } = {}) {
    if (!settings.moments) throw new Error(t`Momente sind ausgeschaltet.`);
    if (!this.#onAir || !this.#tags.length) throw new Error(t`Gerade wird nicht gesendet.`);
    const now = Date.now();
    if (now - this.#lastAt < COOLDOWN) throw new Error(t`Der letzte Moment ist gerade erst gesichert worden.`);
    this.#lastAt = now;
    const m = { id: stamp(now).replace(/\D/g, ''), at: now, reason, by: String(by).slice(0, 40), count, state: 'saving', seconds: 0, error: '', clipUrl: '', clipError: '', file: '', short: '', shortState: '' };
    this.list.unshift(m);
    this.#trim(); this.#save();
    log('info', reason === 'hype' ? t`Ansturm im Chat: Moment wird gesichert` : reason === 'chat' ? t`Moment wird gesichert (!clip von ${m.by})` : t`Moment wird gesichert`);
    const mark = this.#tags.at(-1).ts;
    this.#pending.push({ m, mark, timer: setTimeout(() => { this.#pending = this.#pending.filter((p) => p.m !== m); this.#cut(m, mark); }, AFTER) });
    const job = Promise.resolve().then(() => this.clip(m)).then((r) => {
      if (r?.url) { m.clipUrl = r.url; m.clipId = r.id || ''; log('ok', t`Twitch-Clip erstellt: ${r.url}`); }
      return r;
    }, (e) => { m.clipError = e.message; log('warn', t`Twitch-Clip: ${e.message}`); return null; }).finally(() => { this.#save(); this.onChange(); });
    this.#jobs.set(m.id, job);
    job.finally(() => this.#jobs.delete(m.id));
    this.onChange();
    return m;
  }
  /** Clips, die Zuschauer während des Streams auf Twitch erstellt haben, als Moment übernehmen. download(clipId, datei) lädt das Video. */
  async viewerClips(clips, download) {
    for (const c of clips) {
      if (this.list.some((m) => m.clipId === c.id || (m.clipUrl && m.clipUrl.endsWith(`/${c.id}`)))) continue;
      let id = stamp(c.at).replace(/\D/g, ''); while (this.list.some((m) => m.id === id)) id += '1';
      const m = { id, at: c.at, reason: 'viewer', by: c.by.slice(0, 40), count: 0, state: 'saving', seconds: 0, error: '', clipUrl: c.url, clipId: c.id, clipError: '', file: '', short: '', shortState: '' };
      this.list.unshift(m); this.list.sort((a, b) => b.at - a.at); this.#trim(); this.#save(); this.onChange();
      log('info', t`Clip von ${m.by || t`einem Zuschauer`} wird übernommen`);
      try {
        const dir = this.dir(), file = path.join(dir, `Clip ${stamp(c.at)} ${m.by.replace(/[^\w-]/g, '')}.mp4`.replace(/ \.mp4$/, '.mp4'));
        fs.mkdirSync(dir, { recursive: true });
        await download(c.id, `${file}.part`);
        fs.renameSync(`${file}.part`, file);
        m.file = file; m.seconds = Math.round((await probe(file)).duration);
        this.#finish(m);
        if (settings.shortAuto) this.short(m.id);
      } catch (e) { this.#finish(m, e.message); }
    }
  }
  /** Wartet auf den Twitch-Clip des Moments (für die Antwort im Chat) */
  twitchClip(id) { return this.#jobs.get(id) ?? Promise.resolve(null); }

  async #cut(m, mark) {
    let tags = this.#tags.filter((x) => x.ts >= mark - BEFORE && x.ts <= mark + AFTER);
    const k = tags.findIndex((x) => isKey(x.tag));
    tags = k < 0 ? [] : tags.slice(k);
    const cfg = this.mixer.config;
    if (tags.length < 30 || !cfg[VIDEO] || !cfg[AUDIO]) return this.#finish(m, t`Zu wenig Bild für einen Moment.`);
    try {
      const dir = this.dir(), file = path.join(dir, `Moment ${stamp(m.at)}.mp4`), part = `${file}.part`;
      fs.mkdirSync(dir, { recursive: true });
      await writeMp4(tags, cfg, part);
      fs.renameSync(part, file);
      m.file = file; m.seconds = Math.round((tags.at(-1).ts - tags[0].ts) / 1000);
      log('ok', t`Moment gespeichert: ${path.basename(file)}`);
      this.#finish(m);
      if (settings.shortAuto) this.short(m.id);
    } catch (e) { this.#finish(m, e.message); }
  }
  #finish(m, error = '') {
    m.state = error ? 'error' : 'ready'; m.error = error;
    if (error) log('warn', t`Moment nicht gespeichert: ${error}`);
    this.#save(); this.onChange();
    if (!error) this.#thumb(m).catch(() => { /* ohne Vorschau geht es auch */ });
  }
  /** Vorschaubild aus der Mitte des Moments, für die Liste und den Bericht */
  thumbFile(id) { return path.join(this.thumbs, `${String(id).replace(/\D/g, '')}.jpg`); }
  async #thumb(m) {
    const out = this.thumbFile(m.id);
    fs.mkdirSync(this.thumbs, { recursive: true });
    await runFfmpeg(['-ss', String(Math.max(0, (m.seconds || 2) / 2)), '-i', m.file, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', '-y', out], { low: true });
    m.thumb = true; this.#save(); this.onChange();
  }

  /** Hochformat-Video erstellen. Läuft im Hintergrund, eins nach dem anderen. */
  short(id) {
    const m = this.#find(id);
    if (!m.file || !fs.existsSync(m.file)) throw new Error(t`Das Video gibt es nicht mehr.`);
    if (m.shortState) return;
    m.shortState = 'waiting'; m.error = '';
    this.#queue = this.#queue.then(async () => {
      m.shortState = 'busy'; this.onChange();
      const out = m.file.replace(/\.mp4$/, ' Short.mp4'), part = `${out}.part`;
      try {
        let srt = '';
        try { srt = await this.subtitles(m.file); } catch (e) { log('warn', t`Untertitel: ${e.message}`); }
        try { await makeShort(m.file, part, settings.shortLayout, srt); } finally { if (srt) fs.rmSync(srt, { force: true }); }
        fs.renameSync(part, out);
        m.short = out; log('ok', t`Short gespeichert: ${path.basename(out)}`);
      } catch (e) { fs.rmSync(part, { force: true }); m.error = t`Short: ${e.message}`; log('warn', m.error); } finally { m.shortState = ''; this.#save(); this.onChange(); }
    });
    this.onChange();
  }
  /** Pfad zum Öffnen; what: 'video' oder 'short' */
  path(id, what) {
    const m = this.#find(id), f = what === 'short' ? m.short : m.file;
    if (!f || !fs.existsSync(f)) throw new Error(t`Das Video gibt es nicht mehr.`);
    return f;
  }
  /** Nur aus der Liste. Die Videos bleiben im Ordner. */
  remove(id) { const m = this.#find(id); if (m.state === 'saving' || m.shortState) throw new Error(t`Der Moment wird gerade noch gespeichert.`); this.list = this.list.filter((x) => x !== m); fs.rmSync(this.thumbFile(m.id), { force: true }); this.#save(); this.onChange(); }

  #find(id) { const m = this.list.find((x) => x.id === id); if (!m) throw new Error(t`Moment nicht gefunden.`); return m; }
  #trim() {
    for (const m of this.list.slice(KEEP)) fs.rmSync(this.thumbFile(m.id), { force: true });
    this.list.length = Math.min(this.list.length, KEEP);
  }
  #save() { try { writeJson(this.file, this.list.map(({ shortState, ...m }) => m)); } catch (e) { log('warn', e.message); } }
}
