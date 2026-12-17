// Kurzer Bericht nach jedem Stream: Dauer, Ausfälle, Signal. Bleibt nur auf diesem PC.
import path from 'node:path';
import { DATA } from './paths.mjs';
import { readJson, writeJson } from './config.mjs';

const FILE = path.join(DATA, 'berichte.json'), KEEP = 20, MIN = 60e3;

export class Reports {
  #r = null; #at = 0; #list;
  constructor(file = FILE) { this.file = file; const l = readJson(file, []); this.#list = Array.isArray(l) ? l : []; }
  get last() { return this.#list[0] ?? null; }

  /**
   * Einmal pro Sekunde aufrufen.
   * view: 'live' = Handybild, 'hidden' = Kamera bewusst ausgeblendet, 'weak' oder 'lost' = Ausfall
   */
  tick({ running, view, phone, viewers, reconnects, test }, now) {
    if (!running) return this.finish(now);
    const r = (this.#r ??= { start: now, phoneMs: 0, hiddenMs: 0, seen: false, outages: [], open: null, sum: 0, n: 0, min: null, rtt: 0, loss: 0, peak: 0, reconnects: 0, test: !!test });
    // Nach dem Standby des PCs keine Stunden gutschreiben
    const ms = this.#at ? Math.min(now - this.#at, 5000) : 0;
    this.#at = now;
    if (view === 'live') {
      r.seen = true; r.phoneMs += ms;
      if (phone?.kbps) { r.sum += phone.kbps; r.n++; r.min = r.min === null ? phone.kbps : Math.min(r.min, phone.kbps); }
      r.rtt = Math.max(r.rtt, phone?.rtt ?? 0); r.loss = Math.max(r.loss, phone?.loss ?? 0);
    } else if (view === 'hidden') r.hiddenMs += ms;
    // Vor dem ersten Handybild ist es kein Ausfall, sondern der Vorspann
    const bad = r.seen && (view === 'weak' || view === 'lost') ? view : null;
    if (bad) { r.open ??= { at: now, why: bad, ms: 0 }; r.open.ms = now - r.open.at; } else if (r.open) { r.outages.push(r.open); r.open = null; }
    r.peak = Math.max(r.peak, viewers ?? 0); r.reconnects = Math.max(r.reconnects, reconnects ?? 0);
  }
  finish(now = Date.now()) {
    const r = this.#r;
    this.#r = null; this.#at = 0;
    if (!r || now - r.start < MIN) return;
    // Endet der Stream ohne Handybild, war das der Abschied und kein Ausfall
    this.#list.unshift({
      start: r.start, end: now, phoneMs: r.phoneMs, hiddenMs: r.hiddenMs, outages: r.outages.slice(0, 100), kbps: r.n ? Math.round(r.sum / r.n) : 0, minKbps: r.min ?? 0,
      rtt: r.rtt, loss: r.loss, peak: r.peak, reconnects: r.reconnects, test: r.test,
    });
    this.#list.length = Math.min(this.#list.length, KEEP);
    writeJson(this.file, this.#list);
  }
}
