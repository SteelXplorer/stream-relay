import { EventEmitter } from 'node:events';
import { createReadStream } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { FlvParser, isConfig, isEos, isKey, VIDEO, AUDIO } from './flv.mjs';
import { tr } from './i18n.mjs';

/** Liest eine umgewandelte Datei stückweise in eine kleine Warteschlange. */
class FileSource {
  constructor(item) {
    this.item = item; this.queue = []; this.head = 0; this.ended = false; this.config = {};
    const parser = new FlvParser((t) => {
      if (isEos(t)) return;
      if (isConfig(t)) this.config[t.type] = t; else this.queue.push(t);
    });
    this.stream = createReadStream(item.path, { highWaterMark: 256 * 1024 });
    this.stream.on('data', (d) => {
      try { parser.push(d); } catch (e) { this.error = e; this.ended = true; this.stream.destroy(); }
      if (this.queue.length - this.head > 300) this.stream.pause();
    });
    this.stream.on('end', () => { this.ended = true; });
    this.stream.on('error', (e) => { this.error = e; this.ended = true; });
  }
  peek() { return this.queue[this.head]; }
  shift() {
    const t = this.queue[this.head++];
    if (this.head > 200) { this.queue = this.queue.slice(this.head); this.head = 0; }
    if (this.queue.length - this.head < 150 && !this.ended) this.stream.resume();
    return t;
  }
  get done() { return this.ended && this.head >= this.queue.length; }
  close() { this.stream.destroy(); }
}

/**
 * Erzeugt EINEN durchgehenden Datenstrom aus Handy-Bild und Clips.
 * Geschaltet wird nur auf Keyframes, die Zeitstempel laufen immer weiter.
 */
export class Mixer extends EventEmitter {
  /** Signal kommt an, ist aber zu schwach zum Zeigen */
  weak = false;
  active = 'file'; mode = 'auto'; config = {}; lastKey = null; switchedAt = Date.now();
  #t0 = performance.now(); #last = { [AUDIO]: -1, [VIDEO]: -1 }; #offset = 0;
  #file = null; #next = null; #timer = null; #fileStarted = false;
  #liveConfig = {}; #liveVideoAt = -1e9; #liveSince = 0;

  constructor({ nextItem, stallMs }) { super(); this.nextItem = nextItem; this.stallMs = stallMs; }
  start() { this.#timer = setInterval(() => this.#tick(), 10); }
  stop() { clearInterval(this.#timer); this.#file?.close(); this.#next?.close(); }

  get now() { return performance.now() - this.#t0; }
  get current() { return this.active === 'live' ? null : this.#file?.item ?? null; }
  get liveHealthy() { return performance.now() - this.#liveVideoAt < this.stallMs(); }

  setMode(m) {
    this.mode = m;
    if (m === 'clips' && this.active === 'live') this.#toFile(tr`Auf Clips gestellt`);
  }
  /** Handy hat sich abgemeldet: sofort umschalten statt auf den Stillstand zu warten. */
  liveLost() { if (this.active === 'live') this.#toFile(tr`Handy getrennt`); }
  skip() { if (this.active === 'file') this.#advance(); }
  /** Nach Änderungen an der Clip-Liste oder am Sendeformat aufrufen. */
  refresh({ restart = false } = {}) {
    this.#next?.close(); this.#next = null;
    if (restart) {
      this.#liveConfig = {}; this.#liveSince = 0;
      if (this.active === 'live') this.#toFile(tr`Einstellungen geändert`); else this.#advance();
    } else if (this.active === 'file' && this.#file?.item.standby) this.#advance();
  }
  liveReset() { this.#liveConfig = {}; this.#liveSince = 0; }

  #open() {
    const item = this.nextItem();
    return item ? new FileSource(item) : null;
  }
  #advance() {
    this.#file?.close();
    this.#file = this.#next ?? this.#open();
    this.#next = null; this.#fileStarted = false;
  }
  #toFile(reason) {
    this.active = 'file'; this.#liveSince = 0; this.switchedAt = Date.now();
    this.#advance();
    this.emit('switch', 'file', reason);
  }
  #rebase(firstTs) {
    const end = Math.max(this.#last[AUDIO], this.#last[VIDEO]);
    this.#offset = Math.max(this.now, end + 34) - firstTs;
  }
  #applyConfig(cfg) {
    for (const type of [VIDEO, AUDIO]) {
      const c = cfg[type];
      if (!c || this.config[type]?.data.equals(c.data)) continue;
      this.config[type] = { ...c, data: Buffer.from(c.data) };
      this.emit('tag', this.config[type], Math.max(this.#last[type], 0));
    }
  }
  #emitTag(t) {
    const ts = Math.max(t.ts + this.#offset, this.#last[t.type] + 1);
    this.#last[t.type] = ts;
    if (isKey(t)) this.lastKey = t;
    this.emit('tag', t, ts);
  }

  #tick() {
    if (this.active === 'live') {
      if (this.liveHealthy && !this.weak) return;
      this.#toFile(this.weak ? tr`Signal vom Handy zu schwach` : tr`Kein Bild vom Handy`);
    }
    if (!this.#file) this.#advance();
    const f = this.#file;
    if (!f) return;
    for (let t = f.peek(); t; t = f.peek()) {
      if (!this.#fileStarted) { this.#rebase(t.ts); this.#applyConfig(f.config); this.#fileStarted = true; this.emit('item', f.item); }
      if (t.ts + this.#offset > this.now) break;
      this.#emitTag(f.shift());
    }
    if (f.done) {
      if (f.error) this.emit('fileError', f.item, f.error);
      this.#advance();
    } else if (!this.#next) this.#next = this.#open(); // vorladen, damit keine Lücke entsteht
  }

  /** Nimmt FLV-Tags der Handy-Quelle entgegen. */
  pushLive(t) {
    if (isEos(t)) return;
    if (isConfig(t)) {
      this.#liveConfig[t.type] = t;
      if (this.active === 'live') this.#applyConfig(this.#liveConfig);
      return;
    }
    const now = performance.now();
    if (t.type === VIDEO) {
      if (!this.#liveSince || now - this.#liveVideoAt > 1000) this.#liveSince = now;
      this.#liveVideoAt = now;
    }
    if (this.active !== 'live') {
      // Erst umschalten, wenn das Bild kurz stabil läuft, und nur auf einem Keyframe
      if (this.mode !== 'auto' || this.weak || !isKey(t) || now - this.#liveSince < 1000 || !this.#liveConfig[VIDEO]) return;
      this.active = 'live'; this.switchedAt = Date.now();
      this.#file?.close(); this.#file = null;
      this.#rebase(t.ts); this.#applyConfig(this.#liveConfig);
      this.emit('switch', 'live', tr`Handy sendet`);
    }
    this.#emitTag(t);
  }
}
