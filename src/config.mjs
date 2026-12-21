import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, ROOT } from './paths.mjs';
import { t } from './i18n.mjs';
import './env.mjs';

const FILE = path.join(DATA, 'settings.json');
const APP_FILE = process.env.STREAM_RELAY_APP_CONFIG || path.join(ROOT, 'app-config.json');

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; }
}
export function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Ohne Zeichen, die man beim Abtippen verwechselt (0/o, 1/l/i)
const KEY_CHARS = '23456789abcdefghjkmnpqrstuvwxyz';
const makeKey = () => Array.from({ length: 12 }, () => KEY_CHARS[crypto.randomInt(KEY_CHARS.length)]).join('');

const int = (min, max) => (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : undefined; };
const oneOf = (...a) => (v) => (a.includes(v) ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
/** Eigene Chat-Befehle: höchstens 20, Name aus Buchstaben und Ziffern, Antwort bis 400 Zeichen */
const chatTexts = (v) => {
  if (!Array.isArray(v) || v.length > 20) return undefined;
  const out = [], seen = new Set();
  for (const x of v) {
    const cmd = String(x?.cmd ?? '').trim().replace(/^!/, '').toLowerCase(), text = String(x?.text ?? '').trim();
    if (!/^[a-z0-9äöüß]{2,20}$/.test(cmd) || !text || text.length > 400 || /\p{Cc}/u.test(text) || seen.has(cmd)) return undefined;
    seen.add(cmd); out.push({ cmd, text });
  }
  return out;
};

const SCHEMA = {
  height: [1080, oneOf(720, 1080)],
  fps: [30, oneOf(30, 60)],
  bitrate: [5000, int(1000, 8000)],
  fallbackSeconds: [3, int(1, 30)],
  minPhoneKbps: [500, int(0, 5000)], // darunter laufen Clips, 0 = aus
  clipCount: [20, int(1, 100)],
  clipDays: [0, oneOf(0, 7, 30, 365)],
  clipSource: ['both', oneOf('both', 'twitch', 'own')],
  clipFrame: [true, bool],
  clips: [true, bool], // aus: Pausenbild, in OBS durchsichtig
  setupDone: [false, bool],
  updateCheck: [true, bool],
  shareName: [false, bool], // Twitch-Name an den Entwickler, nur nach Zustimmung
  shareAsked: [false, bool],
  crashReports: ['ask', oneOf('ask', 'always', 'never')],
  language: ['auto', oneOf('auto', 'de', 'en')],
  chat: [false, bool],
  chatMods: [true, bool],
  chatTexts: [[], chatTexts],
  record: [false, bool],
  recordDir: ['', (v) => (typeof v === 'string' && (v === '' || (path.isAbsolute(v) && v.length < 200 && !/[\p{Cc}"<>|?*]/u.test(v))) ? v : undefined)], // '' = Videos\Stream Relay
  standbyImage: ['profile', oneOf('profile', 'own', 'none')],
  standbyText: ['', (v) => (typeof v === 'string' && v.length <= 80 && !/\p{Cc}/u.test(v) ? v.trim() : undefined)], // '' = Standardtext
  autoStart: [false, bool],
  autoStopMinutes: [0, int(0, 720)],
  testMode: [false, bool],
  moments: [false, bool], // Momente: die letzten Sekunden als Video sichern
  hype: ['mid', oneOf('off', 'low', 'mid', 'high')], // automatisch bei viel Chat, 'off' = nur von Hand
  momentTwitch: [true, bool],
  shortLayout: ['blur', oneOf('blur', 'crop')],
  shortAuto: [false, bool],
  momentViewers: [true, bool],
  subtitles: ['off', oneOf('off', 'cpu', 'nvidia')], // Untertitel für Shorts mit Whisper
  obsWatch: [false, bool],
  obsPort: [4455, int(1, 65535)],
  obsFallbackScene: ['', (v) => (typeof v === 'string' && v.length <= 100 && !/\p{Cc}/u.test(v) ? v : undefined)], // '' = nicht umschalten
  obsPassword: ['', (v) => (typeof v === 'string' && v.length <= 100 && !/\p{Cc}/u.test(v) ? v : undefined)],
  push: [false, bool],
  pushTopic: [() => `stream-relay-${makeKey()}${makeKey()}`, (v) => (typeof v === 'string' && /^stream-relay-[a-z0-9]{24}$/.test(v) ? v : undefined)],
  target: ['twitch', oneOf('twitch', 'obs', 'custom')],
  customUrl: ['', (v) => (typeof v === 'string' && (v === '' || /^(rtmps?|srt):\/\/[^\s]+$/.test(v)) ? v : undefined)],
  phoneInfo: [false, bool],
  phoneWhere: [false, bool],
  phoneKey: [() => makeKey() + makeKey(), (v) => (typeof v === 'string' && /^[a-z0-9]{8,40}$/.test(v) ? v : undefined)],
  ingestKey: [() => makeKey(), (v) => (typeof v === 'string' && /^[a-z0-9]{8,40}$/.test(v) ? v : undefined)],
};

export const settings = {};
const raw = readJson(FILE, {});
for (const [k, [def, check]] of Object.entries(SCHEMA)) {
  settings[k] = check(raw[k]) ?? (typeof def === 'function' ? def() : def);
}
writeJson(FILE, settings);

/** Übernimmt nur bekannte, gültige Werte und liefert die geänderten Schlüssel. */
export function updateSettings(patch) {
  const next = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (!Object.hasOwn(SCHEMA, k)) throw new Error(t`Unbekannte Einstellung: ${k}`);
    const ok = SCHEMA[k][1](v);
    if (ok === undefined) throw new Error(t`Ungültiger Wert für ${k}`);
    if (ok !== settings[k]) next[k] = ok;
  }
  Object.assign(settings, next);
  writeJson(FILE, settings);
  return Object.keys(next);
}
export const newIngestKey = () => updateSettings({ ingestKey: makeKey() });

// Die Client-ID gehört zur App, nicht zur Person. Sie kommt aus TWITCH_CLIENT_ID (.env) und wird beim Bauen
// des Pakets in dessen app-config.json geschrieben. Im Repo steht sie nicht.
export const clientId = () => process.env.TWITCH_CLIENT_ID || readJson(APP_FILE, {}).twitchClientId || '';
/** Wer dahintersteht, aus app-config.json. Ohne gültigen https-Link bleibt der Spenden-Knopf weg. */
export function about() {
  const c = readJson(APP_FILE, {}), link = (u) => (typeof u === 'string' && /^https:\/\/[^\s"<>]+$/.test(u) ? u : '');
  return { author: typeof c.author === 'string' ? c.author : '', url: link(c.authorUrl), donate: link(c.donateUrl), share: !!devWebhook() };
}
/** Discord-Webhook des Entwicklers für den freiwillig geteilten Twitch-Namen. Leer: Es wird nie gefragt. */
export function devWebhook() { const u = process.env.DISCORD_WEBHOOK_URL || readJson(APP_FILE, {}).devWebhook; return typeof u === 'string' && /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/.test(u) ? u : ''; }
/** GitHub-Projekt, aus dem Updates kommen. Leer: keine Update-Suche. */
export function repo() { const r = readJson(APP_FILE, {}).repo; return typeof r === 'string' && /^[\w-]{1,39}\/[\w-]{1,100}$/.test(r) ? r : ''; }


export const PORTS = {
  dashboard: Number(process.env.STREAM_RELAY_PORT) || 8787,
  rtmp: Number(process.env.STREAM_RELAY_RTMP) || 1935,
  srt: Number(process.env.STREAM_RELAY_SRT) || 8890,
  rtsp: Number(process.env.STREAM_RELAY_RTSP) || 18554,
  api: Number(process.env.STREAM_RELAY_API) || 19997,
  phone: Number(process.env.STREAM_RELAY_PHONE) || 8891, // Handy-Infos (Moblin, MacroDroid)
};
/** Adresse, auf der Handy-Streams angenommen werden ('' = alle Netzwerke). */
export const BIND = process.env.STREAM_RELAY_BIND || '';
