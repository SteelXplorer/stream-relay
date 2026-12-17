// Steuerung über den eigenen Twitch-Chat. Hört nur auf den Streamer selbst und, wenn erlaubt, auf seine Mods.
// Für die Momente werden außerdem alle Nachrichten gezählt (nur die Anzahl, gespeichert wird nichts).
import { settings } from './config.mjs';
import { log } from './log.mjs';
import { t } from './i18n.mjs';

const URL_WS = 'wss://eventsub.wss.twitch.tv/ws';
const COMMANDS = { clips: 'clips', kamera: 'camera', camera: 'camera', cam: 'camera', weiter: 'skip', skip: 'skip', status: 'status', live: 'live', stop: 'stop', clip: 'clip' };
// Diese darf jeder im Chat nutzen, dazu die eigenen Textbefehle aus den Einstellungen
const PUBLIC = { uptime: 'uptime', bitrate: 'bitrate', clipliste: 'cliplist', cliplist: 'cliplist', akku: 'battery', battery: 'battery', wo: 'where', where: 'where' };
export const BUILTIN = [...Object.keys(COMMANDS), ...Object.keys(PUBLIC)];
const COOLDOWN = 30e3;

/** Wertet eine Chat-Nachricht aus. null = kein Befehl oder keine Berechtigung. Eigene Textbefehle kommen als 'text:<name>'. */
export function readCommand(e, ownerId, mods, texts = []) {
  const m = /^!([a-z0-9äöüß]{2,20})\s*$/i.exec(e?.message?.text ?? ''), name = m?.[1].toLowerCase();
  if (!name || e.broadcaster_user_id !== ownerId) return null;
  // Gemeinsamer Chat: Mods und Zuschauer eines anderen Kanals haben hier nichts zu sagen
  if (e.source_broadcaster_user_id && e.source_broadcaster_user_id !== ownerId) return null;
  if (Object.hasOwn(PUBLIC, name)) return PUBLIC[name];
  if (Object.hasOwn(COMMANDS, name)) {
    const owner = e.chatter_user_id === ownerId, mod = (e.badges ?? []).some((b) => b.set_id === 'moderator' || b.set_id === 'lead_moderator');
    return owner || (mods && mod) ? COMMANDS[name] : null;
  }
  return texts.some((x) => x.cmd === name) ? `text:${name}` : null;
}
const isPublic = (cmd) => cmd.startsWith('text:') || Object.values(PUBLIC).includes(cmd);

export class Chat {
  state = 'off'; error = '';
  #ws = null; #watch = null; #retryAt = 0; #tries = 0; #seen = new Set(); #stopAsked = 0; #last = 0; #used = new Map();

  /** run(cmd, event) führt aus und liefert den Antworttext. onMessage(event) bekommt jede Nachricht. */
  constructor({ twitch, run, onMessage = () => {}, socket = (url) => new WebSocket(url) }) { this.twitch = twitch; this.run = run; this.onMessage = onMessage; this.socket = socket; }
  get status() { return { state: this.state, error: this.error }; }

  /** Regelmäßig aufrufen: verbindet, trennt und verbindet neu, je nach Einstellung. */
  check(now = Date.now()) {
    const want = (settings.chat || settings.moments) && this.twitch.user && this.twitch.can('user:read:chat');
    if (!want) { if (this.state !== 'off') this.#drop('off'); this.error = ''; this.#tries = 0; return; }
    if (this.#ws) { if (now - this.#last > this.wait) this.#again(t`Verbindung zum Chat verloren`); return; }
    if (now >= this.#retryAt) this.#connect(URL_WS);
  }
  #drop(state) { const ws = this.#ws; this.#ws = null; this.state = state; try { ws?.close(); } catch { /* schon zu */ } }
  #again(message) {
    this.#drop('connecting');
    this.error = message; this.#retryAt = Date.now() + Math.min(120, 5 * 2 ** this.#tries++) * 1000;
  }
  #connect(url) {
    const ws = this.socket(url), old = this.#ws, user = this.twitch.user;
    this.#last = Date.now(); this.wait = 20e3;
    if (!old) { this.#ws = ws; this.state = 'connecting'; }
    ws.onmessage = async ({ data }) => {
      let m; try { m = JSON.parse(data); } catch { return; }
      const { message_type: type, message_id: id } = m.metadata ?? {};
      if (type === 'session_welcome') {
        this.wait = ((m.payload.session.keepalive_timeout_seconds || 10) + 10) * 1000; this.#last = Date.now();
        // Umzug auf Wunsch von Twitch: Die Anmeldung zieht mit, die alte Verbindung darf erst jetzt zugehen
        if (old) { if (this.#ws !== old) return ws.close(); this.#ws = ws; old.close(); return; }
        try {
          await this.twitch.api('eventsub/subscriptions', [], { type: 'channel.chat.message', version: '1', condition: { broadcaster_user_id: user.id, user_id: user.id }, transport: { method: 'websocket', session_id: m.payload.session.id } });
          if (this.#ws !== ws) return;
          if (this.state !== 'on') log('ok', settings.chat ? t`Chat-Steuerung ist bereit` : t`Chat wird für Momente mitgelesen`);
          this.state = 'on'; this.error = ''; this.#tries = 0;
        } catch (e) { if (this.#ws === ws) { this.#again(e.message); log('warn', t`Chat-Steuerung: ${e.message}`); } }
        return;
      }
      if (this.#ws !== ws) return;
      this.#last = Date.now();
      if (type === 'session_reconnect') {
        const next = m.payload.session.reconnect_url;
        if (/^wss:\/\/[a-z0-9.-]+\.twitch\.tv[/:?]/i.test(next)) this.#connect(next);
      } else if (type === 'revocation') this.#again(t`Twitch hat den Zugriff auf den Chat beendet`);
      else if (type === 'notification' && !this.#seen.has(id)) {
        this.#seen.add(id); if (this.#seen.size > 200) this.#seen.delete(this.#seen.values().next().value);
        await this.#handle(m.payload.event, user);
      }
    };
    ws.onclose = ws.onerror = () => { if (this.#ws === ws) this.#again(t`Verbindung zum Chat verloren`); };
  }

  async #handle(e, user) {
    try { this.onMessage(e); } catch { /* darf die Befehle nicht stören */ }
    const cmd = readCommand(e, user.id, settings.chatMods, settings.chatTexts);
    // !clip gehört zu den Momenten, alles andere zur Steuerung
    if (!cmd || !(cmd === 'clip' ? settings.moments : settings.chat)) return;
    let text;
    if (isPublic(cmd)) {
      // Befehle für alle: höchstens alle 30 Sekunden, damit niemand den Chat zuspammt
      const now = Date.now();
      if (now - (this.#used.get(cmd) ?? -Infinity) < COOLDOWN) return;
      this.#used.set(cmd, now);
      text = cmd.startsWith('text:') ? settings.chatTexts.find((x) => `text:${x.cmd}` === cmd)?.text : await this.run(cmd, e).catch((x) => x.message);
    } else if (cmd === 'stop' && Date.now() - this.#stopAsked > 30e3) {
      this.#stopAsked = Date.now();
      text = t`Stream wirklich beenden? Dann schreib innerhalb von 30 Sekunden noch einmal !stop.`;
    } else {
      this.#stopAsked = 0;
      log('info', t`Chat-Befehl !${cmd} von ${e.chatter_user_name}`);
      try { text = await this.run(cmd, e); } catch (x) { text = x.message; }
    }
    if (!text || !this.twitch.can('user:write:chat')) return;
    await this.twitch.api('chat/messages', [], { broadcaster_id: user.id, sender_id: user.id, message: text.slice(0, 400), reply_parent_message_id: e.message_id })
      .catch((x) => log('warn', t`Chat-Antwort nicht gesendet: ${x.message}`));
  }
}
