// Lädt MediaMTX und FFmpeg von den offiziellen GitHub-Releases und prüft die SHA-256-Summen.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { BIN, FFMPEG, FFPROBE, MEDIAMTX } from '../src/paths.mjs';
import { t } from '../src/i18n.mjs';

const MTX = {
  name: 'mediamtx_v1.22.1_windows_amd64.zip',
  url: 'https://github.com/bluenviron/mediamtx/releases/download/v1.22.1/mediamtx_v1.22.1_windows_amd64.zip',
  sha: '6e089bab90e6bc95ac1493665935c27c6f0c317df085785f14ed704c366b80a2',
};

async function ffmpegAsset() {
  const r = await fetch('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest', { headers: { 'User-Agent': 'stream-relay' } });
  if (!r.ok) throw new Error(t`GitHub antwortet mit ${r.status}. Bitte später erneut versuchen.`);
  const list = (await r.json()).assets
    .map((a) => ({ a, m: /^ffmpeg-n(\d+)\.(\d+)-latest-win64-gpl-\d+\.\d+\.zip$/.exec(a.name) }))
    .filter((x) => x.m)
    .sort((x, y) => y.m[1] - x.m[1] || y.m[2] - x.m[2]);
  // 8.1 ist die getestete Version, sonst die neueste
  const pick = (list.find((x) => x.m[1] === '8' && x.m[2] === '1') || list[0])?.a;
  if (!pick?.digest?.startsWith('sha256:')) throw new Error(t`Kein passendes FFmpeg-Paket mit Prüfsumme gefunden.`);
  return { name: pick.name, url: pick.browser_download_url, sha: pick.digest.slice(7) };
}

async function download({ name, url, sha }, dir) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length')) || 0;
  const file = path.join(dir, name);
  const out = fs.createWriteStream(file);
  const hash = crypto.createHash('sha256');
  let done = 0, shown = -1;
  for await (const c of r.body) {
    hash.update(c); done += c.length;
    if (!out.write(c)) await new Promise((ok) => out.once('drain', ok));
    const pct = total ? Math.floor((done / total) * 50) * 2 : 0;
    if (pct !== shown) { shown = pct; console.log(`  ${name}: ${pct}%`); }
  }
  await new Promise((ok, no) => out.end((e) => (e ? no(e) : ok())));
  if (hash.digest('hex') !== sha) throw new Error(t`${name}: Prüfsumme stimmt nicht, Datei wird nicht verwendet.`);
  return file;
}

function extract(zip, dir, names) {
  fs.mkdirSync(dir);
  execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir]);
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    if (names.includes(path.basename(f))) fs.copyFileSync(path.join(dir, f), path.join(BIN, path.basename(f)));
  }
}

const missing = (...f) => f.some((x) => !fs.existsSync(x));
if (process.platform !== 'win32') { console.error(t`Das Setup unterstützt derzeit nur Windows (x64).`); process.exit(1); }
fs.mkdirSync(BIN, { recursive: true });
const tmp = fs.mkdtempSync(path.join(BIN, 'tmp-'));
try {
  if (missing(MEDIAMTX)) { console.log(t`Lade MediaMTX ...`); extract(await download(MTX, tmp), path.join(tmp, 'm'), ['mediamtx.exe']); }
  if (missing(FFMPEG, FFPROBE)) { console.log(t`Lade FFmpeg (ca. 200 MB) ...`); extract(await download(await ffmpegAsset(), tmp), path.join(tmp, 'f'), ['ffmpeg.exe', 'ffprobe.exe']); }
  if (missing(MEDIAMTX, FFMPEG, FFPROBE)) throw new Error(t`Ein Programm fehlt nach dem Entpacken.`);
  console.log(t`Setup fertig.`);
} catch (e) { console.error(t`Setup fehlgeschlagen:`, e.message); process.exitCode = 1; }
finally { fs.rmSync(tmp, { recursive: true, force: true }); }
