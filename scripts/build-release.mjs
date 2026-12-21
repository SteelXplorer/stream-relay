// Baut release/StreamRelay.zip und, falls Inno Setup vorhanden ist, release/StreamRelay-Setup.exe. Nur aufgezählte Dateien kommen hinein, nie persönliche Daten.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../src/paths.mjs';
import { clientId, devWebhook, readJson, writeJson } from '../src/config.mjs';
import { buildApp } from './build-app.mjs';

// Optional signieren. Nichts davon steht im Repo, alles kommt aus Umgebungsvariablen:
// SIGN_THUMBPRINT (Zertifikat im Windows-Zertifikatspeicher, z. B. auf einem Token) oder SIGN_PFX + SIGN_PASSWORD,
// dazu bei Bedarf SIGN_TOOL (Pfad zu signtool.exe) und SIGN_TIMESTAMP (Zeitstempeldienst der Zertifizierungsstelle).
function signer() {
  const thumb = process.env.SIGN_THUMBPRINT, pfx = process.env.SIGN_PFX;
  if (!thumb && !pfx) return null;
  let tool = process.env.SIGN_TOOL;
  if (!tool) {
    const kits = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin');
    const found = fs.existsSync(kits) ? fs.readdirSync(kits).filter((v) => /^10\./.test(v)).sort().reverse().map((v) => path.join(kits, v, 'x64', 'signtool.exe')).find((f) => fs.existsSync(f)) : '';
    tool = found;
  }
  if (!tool || !fs.existsSync(tool)) throw new Error('signtool.exe nicht gefunden. Windows SDK installieren oder SIGN_TOOL setzen.');
  const args = ['sign', '/fd', 'sha256', '/tr', process.env.SIGN_TIMESTAMP || 'http://timestamp.digicert.com', '/td', 'sha256',
    ...(thumb ? ['/sha1', thumb] : ['/f', pfx, ...(process.env.SIGN_PASSWORD ? ['/p', process.env.SIGN_PASSWORD] : [])])];
  return { tool, args, sign: (file) => execFileSync(tool, [...args, file], { stdio: 'inherit' }) };
}
const sign = signer();
if (sign) console.log('Signiere mit', sign.tool); else console.log('Ohne Signatur (kein SIGN_THUMBPRINT oder SIGN_PFX gesetzt).');

const out = path.join(ROOT, 'release'), dir = path.join(out, 'StreamRelay'), zip = path.join(out, 'StreamRelay.zip');
fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(zip, { force: true });
fs.mkdirSync(path.join(dir, 'runtime'), { recursive: true });
for (const f of ['src', 'public', 'package.json', 'app-config.json', 'start.bat', 'README.md', 'README.en.md', 'LICENSE', 'licenses', 'scripts/setup.mjs', 'scripts/launch.mjs', 'scripts/stop.mjs']) {
  fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
}
// Geheimnisse stehen nur in .env bzw. Umgebungsvariablen und kommen erst hier ins Paket, nie ins Repo.
// Achtung: Alles, was im Paket steht, kann jeder auslesen, der das Programm installiert.
const packed = path.join(dir, 'app-config.json');
writeJson(packed, { ...readJson(packed, {}), ...(clientId() && { twitchClientId: clientId() }), ...(devWebhook() && { devWebhook: devWebhook() }) });
if (devWebhook()) console.warn('Hinweis: Der Discord-Webhook steckt im Paket und ist für jeden auslesbar, der es installiert.');
fs.copyFileSync(process.execPath, path.join(dir, 'runtime', 'node.exe'));
buildApp(dir);
if (sign) sign.sign(path.join(dir, 'StreamRelay.exe'));
execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', zip, '-C', out, 'StreamRelay']);
console.log(`Fertig: ${zip} (${Math.round(fs.statSync(zip).size / 1e6)} MB)`);
const iscc = path.join(ROOT, 'tools', 'InnoSetup', 'ISCC.exe');
if (fs.existsSync(iscc)) {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')), setup = path.join(out, 'StreamRelay-Setup.exe');
  // Inno Setup signiert Installer und Deinstallationsprogramm selbst, mit demselben Befehl
  const q = (x) => (/\s/.test(x) ? `$q${x}$q` : x);
  const signArgs = sign ? ['/DSign', `/Ssr=${[sign.tool, ...sign.args].map(q).join(' ')} $f`] : [];
  execFileSync(iscc, ['/Qp', `/DAppVersion=${version}`, ...signArgs, path.join(ROOT, 'installer', 'StreamRelay.iss')], { stdio: 'inherit' });
  console.log(`Fertig: ${setup} (${Math.round(fs.statSync(setup).size / 1e6)} MB)`);
} else console.warn('Kein Installer gebaut: Inno Setup fehlt unter tools\\InnoSetup.');
if (!clientId()) console.warn('Achtung: Es ist noch keine Twitch-Client-ID hinterlegt. Trage TWITCH_CLIENT_ID in .env ein (siehe .env.example).');
