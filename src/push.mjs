// Push-Nachrichten aufs Handy über ntfy.sh. Nur aktiv, wenn eingeschaltet; es geht nur der Text der Meldung hinaus.
import { settings } from './config.mjs';
import { hide, log } from './log.mjs';
import { t } from './i18n.mjs';

const SERVER = process.env.STREAM_RELAY_NTFY || 'https://ntfy.sh';
const STABLE = 5000; // erst melden, wenn ein Zustand so lange anhält

export async function sendPush(title, message, { urgent = false, tag = 'movie_camera' } = {}) {
  hide(settings.pushTopic);
  const r = await fetch(SERVER, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ topic: settings.pushTopic, title, message, priority: urgent ? 5 : 3, tags: [tag] }),
  }).catch(() => { throw new Error(t`ntfy.sh ist nicht erreichbar.`); });
  if (r.status === 429) throw new Error(t`ntfy.sh nimmt gerade keine weiteren Nachrichten an. Versuch es später noch einmal.`);
  if (!r.ok) throw new Error(t`ntfy.sh meldet Fehler ${r.status}.`);
}
/** Für automatische Meldungen: ein Fehler darf den Stream nie stören. */
export function notify(...args) {
  if (settings.push) sendPush(...args).catch((e) => log('warn', t`Push-Nachricht nicht gesendet: ${e.message}`));
}

const TEXT = () => ({
  live: [t`Handybild ist auf Sendung`, t`Deine Zuschauer sehen deine Kamera.`, { tag: 'white_check_mark' }],
  weak: [t`Signal zu schwach`, t`Dein Handybild kommt zurück, sobald das Netz wieder besser ist.`, { urgent: true, tag: 'warning' }],
  lost: [t`Kein Signal vom Handy`, t`Prüfe, ob deine Streaming-App noch sendet.`, { urgent: true, tag: 'warning' }],
  offline: [t`Verbindung zum Stream-Ziel unterbrochen`, t`Stream Relay versucht es von selbst weiter.`, { urgent: true, tag: 'rotating_light' }],
});
/** Meldet Wechsel während des Streams. Der erste Zustand nach dem Start wird nur gemerkt. */
export class StateNotifier {
  #seen = null; #since = 0; #told = null;
  constructor(send = notify) { this.send = send; }
  update(state, now) {
    if (!state) { this.#seen = this.#told = null; return; }
    if (state !== this.#seen) { this.#seen = state; this.#since = now; }
    if (now - this.#since < STABLE || state === this.#told) return;
    const first = this.#told === null;
    this.#told = state;
    if (!first) this.send(...TEXT()[state]);
  }
}
