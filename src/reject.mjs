const NAMES = { 1: 'Ziffer Eins', 0: 'Ziffer Null', l: 'kleines L', I: 'großes i', i: 'kleines i', O: 'großes O', o: 'kleines o' };
const show = (c) => (c === ' ' ? 'ein Leerzeichen' : `„${c}“${NAMES[c] ? ` (${NAMES[c]})` : ''}`);
/** Beschreibt den Unterschied zum richtigen Schlüssel, ohne ihn ganz zu verraten. */
export function compareKey(sent, key) {
  if (sent.length !== key.length) return `Der Teil nach „live/“ hat ${sent.length} statt ${key.length} Zeichen.`;
  const wrong = [...key].map((c, i) => i).filter((i) => sent[i] !== key[i]);
  if (wrong.length > 2) return 'Der Teil nach „live/“ ist ein anderer Schlüssel. Wurde er inzwischen erneuert?';
  return wrong.map((i) => `Das ${i + 1}. Zeichen nach „live/“ ist ${show(sent[i])}, richtig ist ${show(key[i])}.`).join(' ');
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
  if (/invalid stream ID ''/.test(reason)) text = 'Die Stream-ID fehlt. Trage sie in der App in das Feld „streamid“ ein.';
  else if (/invalid stream ID '(?=publish:)/i.test(reason) && !/invalid stream ID 'publish:/.test(reason)) text = '„publish:“ muss kleingeschrieben sein.';
  else if (/invalid stream ID/.test(reason)) text = 'Die Stream-ID hat die falsche Form. Sie muss genau so in der App stehen wie hier, mit „publish:“ am Anfang.';
  else if (key && /path 'live\/([^']*)'/.test(reason)) text = `${protocol === 'SRT' ? 'Die Stream-ID' : 'Der Stream-Schlüssel'} hat einen Tippfehler. ${compareKey(/path 'live\/([^']*)'/.exec(reason)[1], key)}`;
  else if (/not configured|authentication|not authorized/i.test(reason)) text = protocol === 'SRT' ? 'Die Stream-ID stimmt nicht. Vergleiche sie Zeichen für Zeichen.' : 'Der Stream-Schlüssel stimmt nicht. Vergleiche ihn Zeichen für Zeichen.';
  else if (/passphrase|encrypt/i.test(reason)) text = 'Die App verschlüsselt mit einer Passphrase. Lass dieses Feld leer.';
  else text = `Grund: ${reason}`;
  return { ip, protocol, text };
}
