const entries = [];
const secrets = new Set();
let id = 0;

/** Werte, die nie im Protokoll auftauchen dürfen (Stream-Key, Tokens, Empfangsschlüssel). */
export const hide = (s) => { if (s && String(s).length >= 6) secrets.add(String(s)); };
export function redact(t) {
  let s = String(t);
  for (const x of secrets) s = s.replaceAll(x, '***');
  return s.replace(/live_\d+_\w+/g, '***');
}
export function log(level, msg) {
  const e = { id: ++id, time: Date.now(), level, msg: redact(msg).slice(0, 500) };
  entries.push(e);
  if (entries.length > 200) entries.shift();
  console.log(`${new Date(e.time).toLocaleTimeString('de-DE')} [${level}] ${e.msg}`);
}
export const recent = () => entries.slice(-80).reverse();
