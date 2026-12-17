const WINDOW = 5000; // Durchschnitt über 5 s, damit kurze Schwankungen nichts auslösen

/** Entscheidet, ob das Handy-Signal zu schwach ist. Zurück geht es erst mit 30 % Abstand zur Grenze, sonst flackert es. */
export class SignalWatch {
  weak = false; kbps = null; #samples = [];
  reset() { this.weak = false; this.kbps = null; this.#samples = []; }
  push(bytes, now, limit) {
    const s = this.#samples;
    s.push({ bytes, now });
    while (s.length > 2 && now - s[1].now >= WINDOW) s.shift();
    const span = now - s[0].now;
    if (!limit) this.weak = false;
    if (span < WINDOW) return this.weak;
    this.kbps = ((bytes - s[0].bytes) * 8) / span;
    if (limit) this.weak = this.kbps < (this.weak ? limit * 1.3 : limit);
    return this.weak;
  }
}
