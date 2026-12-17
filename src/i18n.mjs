// Zweisprachigkeit: Der deutsche Text ist zugleich der Schlüssel, en.mjs enthält die Übersetzung.
import { settings } from './config.mjs';
import EN from './en.mjs';

const SYSTEM = (process.env.STREAM_RELAY_LANG || Intl.DateTimeFormat().resolvedOptions().locale).toLowerCase().startsWith('de') ? 'de' : 'en';
export const lang = () => (settings.language === 'auto' ? SYSTEM : settings.language);
export const locale = () => (lang() === 'de' ? 'de-DE' : 'en-GB');

const keyOf = (parts) => parts.reduce((a, x, i) => `${a}{${i - 1}}${x}`);
const look = (key) => (lang() === 'en' ? EN[key] ?? key : key);
/** Als Vorlage benutzen: t`Version ${v} ist da` hat den Schlüssel „Version {0} ist da“. */
export const t = (parts, ...values) => look(keyOf(parts)).replace(/\{(\d+)\}/g, (_, i) => values[i]);
export const tr = t; // für Dateien, in denen t schon etwas anderes heißt
export const decimal = (n, digits = 1) => Number(n).toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

const ATTR = /\b(aria-label|placeholder|alt)="([^"]*[a-zäöü][^"]*)"/g;
/**
 * Übersetzt den sichtbaren Teil einer Seite. Ein Abschnitt reicht von Block zu Block und darf <a>, <b> und <br> enthalten,
 * damit ganze Sätze übersetzt werden. Steht alles in einzelnen Links, zählt jeder Link für sich.
 */
export function mapHtml(html, fn) {
  const text = (s) => s.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, x, b) => (/\p{L}{2}/u.test(x) ? a + fn(x.replace(/\s+/g, ' ')) + b : a + x + b));
  const out = [];
  let run = '';
  const flush = () => {
    const outside = run.replace(/<(a|b)\b[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, '');
    out.push(/\p{L}{2}/u.test(outside) ? text(run) : run.replace(/>([^<]+)</g, (_, x) => `>${text(x)}<`));
    run = '';
  };
  for (const part of html.split(/(<!--[\s\S]*?-->|<[^>]+>)/)) {
    if (/^<(?!\/?(a|b|br)\b)/.test(part)) { flush(); out.push(part); } else run += part;
  }
  flush();
  return out.join('').replace(ATTR, (_, name, x) => `${name}="${fn(x)}"`);
}
/** Seite in der eingestellten Sprache, samt Wörterbuch für das Skript darin. */
export function localize(page) {
  const at = page.indexOf('<body'), end = page.indexOf('<script>');
  if (at < 0 || end < at) return page;
  const dict = JSON.stringify(lang() === 'en' ? EN : {}).replace(/</g, '\\u003c');
  return page.slice(0, at).replace('<html lang="de">', `<html lang="${lang()}">`) + (lang() === 'en' ? mapHtml(page.slice(at, end), look) : page.slice(at, end))
    + `<script>const LOCALE = '${locale()}', DICT = ${dict};</script>\n` + page.slice(end);
}
