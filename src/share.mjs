// Freiwillig: Der Streamer kann dem Entwickler seinen Twitch-Namen mitteilen, damit der mal im Chat vorbeischaut.
// Gesendet wird nur nach Zustimmung, nur Anzeigename und Kanaladresse, und nur einmal je Twitch-Konto.
import path from 'node:path';
import { DATA } from './paths.mjs';
import { devWebhook, readJson, writeJson } from './config.mjs';
import { log } from './log.mjs';
import { tr } from './i18n.mjs';

/** Discord würde * _ ~ ` | > als Formatierung lesen */
const plain = (s) => String(s).replace(/[\\*_~`|>[\]()]/g, '\\$&').slice(0, 60);

export class Share {
  #busy = false;
  constructor({ file = path.join(DATA, 'geteilt.json'), url = devWebhook, allowed, send = fetch } = {}) {
    this.file = file; this.url = url; this.allowed = allowed; this.send = send;
  }

  /** Sendet, falls erlaubt und für dieses Konto noch nicht geschehen. Liefert true, wenn jetzt gesendet wurde. */
  async check(user) {
    const url = this.url();
    if (!url || !user?.id || !this.allowed() || this.#busy) return false;
    const done = readJson(this.file, {});
    if (done[user.id]) return false;
    this.#busy = true;
    try {
      const login = /^\w{1,25}$/.test(user.login) ? user.login : '';
      const r = await this.send(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ username: 'Stream Relay', allowed_mentions: { parse: [] }, content: `Neuer Nutzer von Stream Relay: **${plain(user.name || login)}**${login ? ` – https://www.twitch.tv/${login}` : ''}` }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      writeJson(this.file, { ...readJson(this.file, {}), [user.id]: Date.now() });
      log('info', tr`Twitch-Name an den Entwickler übermittelt`);
      return true;
    } catch (e) {
      log('warn', tr`Twitch-Name ließ sich nicht übermitteln, neuer Versuch beim nächsten Start: ${e.message}`);
      return false;
    } finally { this.#busy = false; }
  }
}
