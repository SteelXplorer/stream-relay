// Freiwillig: Der Streamer kann dem Entwickler seinen Twitch-Namen mitteilen, damit der mal im Chat vorbeischaut.
// Gesendet wird nur nach Zustimmung, nur Anzeigename und Kanaladresse, und nur einmal je Twitch-Konto.
import fs from 'node:fs';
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

// --- Absturzberichte ------------------------------------------------------------------------------------------------
// Stürzt Stream Relay ab, landet der Problembericht (ohne Schlüssel, Namen, Adressen) in einer Datei.
// Beim nächsten Start fragt das Dashboard, ob er an den Entwickler darf, oder sendet ihn, wenn das so eingestellt ist.
export class Crashes {
  #busy = false;
  constructor({ file = path.join(DATA, 'absturz.json'), url = devWebhook, mode = () => 'ask', send = fetch } = {}) {
    this.file = file; this.url = url; this.mode = mode; this.send = send;
  }
  /** Synchron, damit es auch kurz vor dem Ende des Prozesses klappt */
  save(error, version, report) {
    try { writeJson(this.file, { at: Date.now(), version, error: String(error).slice(0, 1500), report: String(report).slice(0, 60000) }); } catch { /* nichts zu machen */ }
  }
  get pending() { const c = readJson(this.file, null); return c?.at && this.url() ? c : null; }
  get status() { const c = this.pending; return c && { at: c.at, version: c.version, error: c.error.split('\n')[0].slice(0, 200) }; }
  drop() { fs.rmSync(this.file, { force: true }); }
  /** Beim Start: je nach Einstellung senden, verwerfen oder auf die Antwort im Dashboard warten */
  async start() {
    if (!this.pending) return;
    const m = this.mode();
    if (m === 'never') this.drop(); else if (m === 'always') await this.submit().catch(() => {});
  }
  async submit() {
    const c = this.pending;
    if (!c || this.#busy) return false;
    this.#busy = true;
    try {
      const form = new FormData();
      form.append('payload_json', JSON.stringify({ username: 'Stream Relay', allowed_mentions: { parse: [] }, content: `Absturz in Stream Relay ${plain(c.version)}: \`${c.error.split('\n')[0].slice(0, 300).replace(/`/g, "'")}\`` }));
      form.append('files[0]', new Blob([`Fehler:\n${c.error}\n\n${c.report}`], { type: 'text/plain' }), 'problembericht.txt');
      const r = await this.send(this.url(), { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.drop();
      log('info', tr`Absturzbericht an den Entwickler gesendet`);
      return true;
    } catch (e) {
      log('warn', tr`Absturzbericht ließ sich nicht senden: ${e.message}`);
      throw e;
    } finally { this.#busy = false; }
  }
}
