// Kurzer Bericht nach jedem Stream: Dauer, Ausfälle, Signal. Bleibt nur auf diesem PC.
import path from 'node:path';
import { DATA } from './paths.mjs';
import { readJson, writeJson } from './config.mjs';

const FILE = path.join(DATA, 'berichte.json'), KEEP = 20, MIN = 60e3;
const minute = (c) => ({ m: c.m, out: Math.round(c.out / c.n), phone: Math.round(c.phone / c.n), rtt: c.rttN ? Math.round(c.rtt / c.rttN) : null, cpu: c.cpu, gpu: c.gpu, ram: c.ram, drop: c.drop });

export class Reports {
  #r = null; #at = 0; #list;
  constructor(file = FILE) { this.file = file; const l = readJson(file, []); this.#list = Array.isArray(l) ? l : []; }
  get last() { return this.#list[0] ?? null; }

  /**
   * Einmal pro Sekunde aufrufen.
   * view: 'live' = Handybild, 'hidden' = Kamera bewusst ausgeblendet, 'weak' oder 'lost' = Ausfall
   * health: aktueller Messpunkt des Zustands, alerts: Kennungen der offenen Warnungen
   */
  tick({ running, view, phone, viewers, reconnects, test, health, alerts = [] }, now) {
    if (!running) return this.finish(now);
    const r = (this.#r ??= { start: now, phoneMs: 0, hiddenMs: 0, seen: false, outages: [], open: null, sum: 0, n: 0, min: null, rtt: 0, loss: 0, peak: 0, reconnects: 0, test: !!test, minutes: [], min1: null, alerts: [], openAlerts: {} });
    this.#health(r, health, alerts, now);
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
  /** Verlauf je Minute (Mittel, bei der Last das Maximum) und Warnungen mit Dauer */
  #health(r, s, alerts, now) {
    if (s) {
      const m = Math.floor((now - r.start) / 60e3);
      if (r.min1 && r.min1.m !== m) { r.minutes.push(minute(r.min1)); r.min1 = null; if (r.minutes.length > 720) r.minutes.shift(); }
      const c = (r.min1 ??= { m, n: 0, out: 0, phone: 0, rttN: 0, rtt: 0, cpu: null, gpu: null, ram: null, drop: null });
      c.n++; c.out += s.out || 0; c.phone += s.phone || 0;
      if (s.rtt != null) { c.rtt += s.rtt; c.rttN++; }
      for (const [k, v] of [['cpu', s.cpu], ['gpu', s.gpu], ['ram', s.ram], ['drop', s.obsDrop]]) if (v != null) c[k] = Math.max(c[k] ?? 0, v);
    }
    for (const id of alerts) { r.openAlerts[id] ??= { id, at: now, ms: 0 }; r.openAlerts[id].ms = now - r.openAlerts[id].at; }
    for (const [id, a] of Object.entries(r.openAlerts)) if (!alerts.includes(id)) { r.alerts.push(a); delete r.openAlerts[id]; }
  }
  finish(now = Date.now()) {
    const r = this.#r;
    this.#r = null; this.#at = 0;
    if (!r || now - r.start < MIN) return;
    // Endet der Stream ohne Handybild, war das der Abschied und kein Ausfall
    this.#list.unshift({
      start: r.start, end: now, phoneMs: r.phoneMs, hiddenMs: r.hiddenMs, outages: r.outages.slice(0, 100), kbps: r.n ? Math.round(r.sum / r.n) : 0, minKbps: r.min ?? 0,
      rtt: r.rtt, loss: r.loss, peak: r.peak, reconnects: r.reconnects, test: r.test,
      minutes: [...r.minutes, ...(r.min1 ? [minute(r.min1)] : [])], alerts: [...r.alerts, ...Object.values(r.openAlerts)].sort((a, b) => a.at - b.at).slice(0, 100),
    });
    this.#list.length = Math.min(this.#list.length, KEEP);
    writeJson(this.file, this.#list);
  }
}
