// Minimaler FLV-Leser/-Schreiber. Mehr braucht es nicht, um zwischen Quellen mit
// identischem Format umzuschalten, ohne die Verbindung zu Twitch zu trennen.
export const AUDIO = 8, VIDEO = 9;
export const FLV_HEADER = Buffer.from([0x46, 0x4c, 0x56, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0]);

export class FlvParser {
  #chunks = []; #size = 0; #header = false; #need = 13;
  constructor(onTag) { this.onTag = onTag; }
  push(chunk) {
    this.#chunks.push(chunk); this.#size += chunk.length;
    if (this.#size < this.#need) return;
    let buf = this.#chunks.length === 1 ? this.#chunks[0] : Buffer.concat(this.#chunks);
    let pos = 0;
    for (;;) {
      if (!this.#header) {
        if (buf.length < 13) { this.#need = 13; break; }
        if (buf.toString('latin1', 0, 3) !== 'FLV') throw new Error('Kein FLV-Datenstrom');
        pos = 13; this.#header = true;
      }
      if (buf.length - pos < 11) { this.#need = 11; break; }
      const len = buf.readUIntBE(pos + 1, 3), total = 11 + len + 4;
      if (buf.length - pos < total) { this.#need = total; break; }
      const ts = buf.readUIntBE(pos + 4, 3) + buf[pos + 7] * 0x1000000;
      const type = buf[pos] & 0x1f;
      if ((type === AUDIO || type === VIDEO) && len > 1) this.onTag({ type, ts, data: buf.subarray(pos + 11, pos + 11 + len) });
      pos += total;
    }
    buf = buf.subarray(pos);
    this.#chunks = buf.length ? [buf] : []; this.#size = buf.length;
  }
}

export function encodeTag({ type, data }, ts) {
  const b = Buffer.allocUnsafe(15 + data.length), t = Math.max(0, Math.round(ts));
  b[0] = type;
  b.writeUIntBE(data.length, 1, 3);
  b.writeUIntBE(t & 0xffffff, 4, 3);
  b[7] = (t >>> 24) & 0xff;
  b.writeUIntBE(0, 8, 3);
  data.copy(b, 11);
  b.writeUInt32BE(11 + data.length, 11 + data.length);
  return b;
}
/** H.264/AAC-Konfiguration (Sequence Header) */
export const isConfig = (t) => (t.type === VIDEO ? t.data[1] === 0 : t.data[0] >> 4 === 10 && t.data[1] === 0);
export const isEos = (t) => t.type === VIDEO && t.data[1] === 2;
export const isKey = (t) => t.type === VIDEO && t.data[0] >> 4 === 1 && t.data[1] === 1;
