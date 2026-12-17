// Stellt alles zusammen, was bei der Fehlersuche hilft. Persönliches wird entfernt, verschickt wird nichts.
import os from 'node:os';
import { settings } from './config.mjs';
import { redact } from './log.mjs';
import { t } from './i18n.mjs';

// Nur diese Einstellungen: Schlüssel, Adressen, Ordner und eigene Texte fehlen mit Absicht
const SAFE = ['target', 'height', 'fps', 'bitrate', 'fallbackSeconds', 'minPhoneKbps', 'clips', 'clipSource', 'clipCount', 'clipDays', 'clipFrame', 'autoStart', 'autoStopMinutes', 'testMode', 'push', 'chat', 'chatMods', 'record', 'updateCheck', 'shareName', 'crashReports', 'phoneInfo', 'phoneWhere', 'language',
  'moments', 'hype', 'momentTwitch', 'shortLayout', 'shortAuto', 'momentViewers', 'subtitles', 'obsWatch', 'obsPort', 'obsFallbackScene'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Entfernt Schlüssel, Namen, Ordner, E-Mail- und Netzwerkadressen. */
export function anonymize(text, names = []) {
  let s = redact(text);
  const words = [...names, os.hostname()].filter((n) => n && n.length >= 3).sort((a, b) => b.length - a.length);
  for (const n of words) s = s.replace(new RegExp(esc(n), 'gi'), '<Name>');
  return s
    .replace(/\b[a-z]:\\Users\\[^\\\s"':]+/gi, 'C:\\Users\\<Name>')
    .replace(/\b[a-z]+:\/\/[^\s"'<>]+/gi, (u) => `${u.split('://')[0]}://<Adresse>`)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<E-Mail>')
    .replace(/\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)(\d{1,3})\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '$1.x.x.x')
    .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}\b/gi, '<IPv6>')
    .replace(/[„“][^“”]*[“”]/g, '„…“');
}

export function problemReport(s, names = []) {
  const yes = (v) => (v === true ? t`ja` : v === false ? t`nein` : v ?? '-'), p = s.phone, o = s.output, h = s.health;
  const lines = [
    `Stream Relay ${s.version}`,
    t`Windows ${os.release()}, Node ${process.version}, ${Math.round(os.totalmem() / 2 ** 30)} GB RAM, ${os.cpus().length} Kerne`,
    t`Encoder: ${s.encoder}`, '',
    t`Ziel: ${settings.target}, Zustand ${o.state}, ${o.kbps} kbit/s, neu verbunden ${o.reconnects}, Fehler: ${o.error || '-'}`,
    t`Handy: verbunden ${yes(p.connected)}, ${p.protocol ?? '-'}, ${p.kbps ?? 0} kbit/s, ${p.rtt ?? '-'} ms, Verlust ${p.loss ?? '-'} %, Spuren: ${(p.tracks ?? []).join(', ') || '-'}`,
    t`Empfang: ${p.serverError || 'ok'}, abgewiesen: ${p.rejected?.text || '-'}`,
    t`Im Bild: ${s.source.active}, Modus ${s.source.mode}`,
    t`Twitch: angemeldet ${yes(!!s.twitch.user)}, Fehler: ${s.twitch.error || '-'}; Chat: ${s.chat.state} ${s.chat.error}`,
    t`Clips: ${s.clips.list.filter((c) => c.ready).length} von ${s.clips.list.length} bereit, Fehler: ${s.clips.error || '-'}`,
    t`Aufnahme: ${yes(s.record.active)}, Fehler: ${s.record.error || '-'}`,
    t`Zustand: ${h.current ? t`CPU ${h.current.cpu ?? '-'} %, RAM ${h.current.ram} %, GPU ${h.current.gpu ?? '-'} %, ${h.current.rtt ?? '-'} ms, Verlust ${h.current.loss ?? '-'} %` : t`wird nicht gemessen`}; Warnungen: ${h.alerts.map((a) => a.id).join(', ') || '-'}`,
    t`OBS: ${h.obs.state} ${h.obs.error} ${h.obs.version}; Momente: ${s.moments.list.length}, Fehler: ${s.moments.list.find((m) => m.error)?.error || '-'}`,
    t`Firewall: ${s.setup.firewall ? JSON.stringify(s.setup.firewall) : t`nicht geprüft`}, Anschluss: ${s.setup.line ?? t`nicht geprüft`}`,
    t`Netzwerke: ${s.connect.addresses.length}, Tailscale ${yes(!!s.connect.tailscale)}`, '',
    t`Einstellungen:`, ...SAFE.map((k) => `  ${k}: ${settings[k]}`), '',
    t`Protokoll (neueste zuerst):`, ...s.log.map((l) => `  ${new Date(l.time).toLocaleTimeString('de-DE')} [${l.level}] ${l.msg}`),
  ];
  return anonymize(lines.join('\n'), names);
}
