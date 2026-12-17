// Sucht auf GitHub nach neuen Versionen. Geladen und installiert wird nur auf Knopfdruck, nie während eines Streams.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA, ROOT } from './paths.mjs';
import { readJson, repo } from './config.mjs';
import { log } from './log.mjs';
import { t } from './i18n.mjs';

export const VERSION = readJson(path.join(ROOT, 'package.json'), {}).version || '0.0.0';
const NAME = 'StreamRelay-Setup.exe', DIR = path.join(DATA, 'update'), MAX = 300e6;
const TEST = process.env.STREAM_RELAY_UPDATE_API; // nur für Tests
// Nur der Installer legt diese Datei an. ZIP-Nutzer bekommen stattdessen den Link zur Download-Seite.
const installed = fs.existsSync(path.join(ROOT, 'unins000.exe'));

const parts = (v) => /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(v)?.slice(1).map(Number);
export function newer(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}
/** Wertet die Antwort von GitHub aus. Dateien von anderen Adressen oder ohne Prüfsumme werden nicht verwendet. */
export function readRelease(j, current, prefix) {
  if (!j || j.draft || j.prerelease || !newer(j.tag_name, current)) return null;
  const a = j.assets?.find((x) => x.name === NAME), sha = /^sha256:([0-9a-f]{64})$/.exec(a?.digest)?.[1];
  const ok = sha && typeof a.browser_download_url === 'string' && a.browser_download_url.startsWith(prefix) && a.size > 0 && a.size < MAX;
  return { version: parts(j.tag_name).join('.'), file: ok ? { url: a.browser_download_url, sha, size: a.size } : null };
}

// state: idle, checking, loading, installing
const u = { state: 'idle', percent: 0, error: '', checkedAt: 0, found: null };
export const updateStatus = () => ({
  state: u.state, percent: u.percent, error: u.error, checkedAt: u.checkedAt, version: u.found?.version ?? null,
  auto: installed && !!u.found?.file, page: repo() ? `https://github.com/${repo()}/releases/latest` : '',
});

async function latest() {
  const r = await fetch(TEST || `https://api.github.com/repos/${repo()}/releases/latest`, { headers: { 'User-Agent': 'stream-relay', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(t`GitHub antwortet mit ${r.status}.`);
  return readRelease(await r.json(), VERSION, TEST ? new URL(TEST).origin : `https://github.com/${repo()}/releases/download/`);
}
export async function checkUpdate() {
  if (u.state !== 'idle' || !repo()) return;
  u.state = 'checking'; u.error = '';
  try {
    const was = u.found?.version;
    u.found = await latest(); u.checkedAt = Date.now();
    if (u.found && u.found.version !== was) log('info', t`Neue Version ${u.found.version} ist verfügbar`);
  } catch { u.error = t`Die Suche nach Updates hat nicht geklappt. Prüfe deine Internetverbindung.`; } finally { u.state = 'idle'; }
}

async function download({ url, sha, size }) {
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, NAME), tmp = `${file}.teil`, hash = crypto.createHash('sha256'), fd = fs.openSync(tmp, 'w');
  let done = 0;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'stream-relay' }, signal: AbortSignal.timeout(20 * 60e3) });
    if (!r.ok) throw new Error(t`GitHub antwortet mit ${r.status}.`);
    for await (const c of r.body) {
      done += c.length;
      if (done > size) throw new Error(t`Die Datei ist größer als angekündigt.`);
      hash.update(c); fs.writeSync(fd, c); u.percent = Math.floor((done / size) * 100);
    }
  } finally { fs.closeSync(fd); }
  if (hash.digest('hex') !== sha) throw new Error(t`Die Prüfsumme stimmt nicht. Die Datei wird nicht verwendet.`);
  fs.renameSync(tmp, file);
  return file;
}

/** Lädt, prüft und startet den Installer. Er beendet Stream Relay und startet die neue Version. */
export function installUpdate(busy) {
  if (u.state !== 'idle') return;
  if (!installed || !u.found?.file) throw new Error(t`Bitte lade die neue Version von der Download-Seite.`);
  const check = () => { const b = busy(); if (b) throw new Error(b); };
  check();
  u.state = 'loading'; u.percent = 0; u.error = '';
  (async () => {
    try {
      // Frisch nachfragen, falls inzwischen etwas Neueres erschienen ist
      const now = await latest().catch(() => { throw new Error(t`GitHub ist nicht erreichbar.`); });
      if (!now?.file) throw new Error(t`Die Datei ist gerade nicht verfügbar.`);
      u.found = now;
      const { file, version } = now;
      log('info', t`Version ${version} wird geladen`);
      const exe = await download(file);
      check(); // inzwischen könnte ein Stream gestartet sein
      u.state = 'installing';
      log('info', t`Version ${version} wird installiert`);
      const code = await new Promise((ok, no) => {
        const p = spawn(exe, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/UPDATE', `/DIR=${ROOT}`], { detached: true, stdio: 'ignore' });
        p.on('error', no); p.on('exit', ok); p.unref();
      });
      // Nur erreichbar, wenn der Installer dieses Programm nicht beendet hat
      throw new Error(t`Die Installation wurde abgebrochen (Code ${code}).`);
    } catch (e) {
      u.state = 'idle'; u.error = t`Update nicht installiert: ${e.message}`; log('error', u.error); clean();
    }
  })();
}
const clean = () => { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* Installer schließt gerade noch */ } };

export function watchUpdates(enabled) {
  const run = () => { if (u.state === 'idle') clean(); if (enabled()) checkUpdate(); };
  setTimeout(run, 10e3).unref(); setInterval(run, 12 * 3600e3).unref();
}
