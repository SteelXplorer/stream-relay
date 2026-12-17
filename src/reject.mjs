import { t } from './i18n.mjs';
const NAMES = () => ({ 1: t`Ziffer Eins`, 0: t`Ziffer Null`, l: t`kleines L`, I: t`großes i`, i: t`kleines i`, O: t`großes O`, o: t`kleines o` });
const show = (c) => (c === ' ' ? t`ein Leerzeichen` : `„${c}“${NAMES()[c] ? ` (${NAMES()[c]})` : ''}`);
/** Beschreibt den Unterschied zum richtigen Schlüssel, ohne ihn ganz zu verraten. */
export function compareKey(sent, key) {
  if (sent.length !== key.length) return t`Der Teil nach „live/“ hat ${sent.length} statt ${key.length} Zeichen.`;
  const wrong = [...key].map((c, i) => i).filter((i) => sent[i] !== key[i]);
  if (wrong.length > 2) return t`Der Teil nach „live/“ ist ein anderer Schlüssel. Wurde er inzwischen erneuert?`;
  return wrong.map((i) => t`Das ${i + 1}. Zeichen nach „live/“ ist ${show(sent[i])}, richtig ist ${show(key[i])}.`).join(' ');
}

/** Übersetzt, warum MediaMTX ein Handy abgewiesen hat. null = normales Verbindungsende. */
export function explainReject(line, key = '') {
  const m = /\[(SRT|RTMP)\] \[conn \[?([^\]\s]+?)\]?:\d+\] closed: (.*)/.exec(line);
  if (!m) return null;
  const [, protocol, ip, reason] = m;
  // Ein Browser hat den RTMP-Port aufgerufen: Das ist der Netzwerktest aus dem Assistenten
  if (/invalid rtmp version/i.test(reason)) return { ip, reach: true };
  let text;
  if (/^(EOF|terminated)|connection was forcibly closed|i\/o timeout|deadline|connection reset/i.test(reason)) return null;
  if (/invalid stream ID ''/.test(reason)) text = t`Die Stream-ID fehlt. Trage sie in der App in das Feld „streamid“ ein.`;
  else if (/invalid stream ID '(?=publish:)/i.test(reason) && !/invalid stream ID 'publish:/.test(reason)) text = t`„publish:“ muss kleingeschrieben sein.`;
  else if (/invalid stream ID/.test(reason)) text = t`Die Stream-ID hat die falsche Form. Sie muss genau so in der App stehen wie hier, mit „publish:“ am Anfang.`;
  else if (key && /path 'live\/([^']*)'/.test(reason)) text = t`${protocol === 'SRT' ? t`Die Stream-ID` : t`Der Stream-Schlüssel`} hat einen Tippfehler. ${compareKey(/path 'live\/([^']*)'/.exec(reason)[1], key)}`;
  else if (/not configured|authentication|not authorized/i.test(reason)) text = protocol === 'SRT' ? t`Die Stream-ID stimmt nicht. Vergleiche sie Zeichen für Zeichen.` : t`Der Stream-Schlüssel stimmt nicht. Vergleiche ihn Zeichen für Zeichen.`;
  else if (/passphrase|encrypt/i.test(reason)) text = t`Die App verschlüsselt mit einer Passphrase. Lass dieses Feld leer.`;
  else text = t`Grund: ${reason}`;
  return { ip, protocol, text };
}
