// Baut release/StreamRelay.zip und, falls Inno Setup vorhanden ist, release/StreamRelay-Setup.exe. Nur aufgezählte Dateien kommen hinein, nie persönliche Daten.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../src/paths.mjs';
import { clientId } from '../src/config.mjs';
import { buildApp } from './build-app.mjs';

const out = path.join(ROOT, 'release'), dir = path.join(out, 'StreamRelay'), zip = path.join(out, 'StreamRelay.zip');
fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(zip, { force: true });
fs.mkdirSync(path.join(dir, 'runtime'), { recursive: true });
for (const f of ['src', 'public', 'package.json', 'app-config.json', 'start.bat', 'README.md', 'README.en.md', 'LICENSE', 'licenses', 'scripts/setup.mjs', 'scripts/launch.mjs', 'scripts/stop.mjs']) {
  fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
}
fs.copyFileSync(process.execPath, path.join(dir, 'runtime', 'node.exe'));
buildApp(dir);
execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', zip, '-C', out, 'StreamRelay']);
console.log(`Fertig: ${zip} (${Math.round(fs.statSync(zip).size / 1e6)} MB)`);
const iscc = path.join(ROOT, 'tools', 'InnoSetup', 'ISCC.exe');
if (fs.existsSync(iscc)) {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')), setup = path.join(out, 'StreamRelay-Setup.exe');
  execFileSync(iscc, ['/Qp', `/DAppVersion=${version}`, path.join(ROOT, 'installer', 'StreamRelay.iss')], { stdio: 'inherit' });
  console.log(`Fertig: ${setup} (${Math.round(fs.statSync(setup).size / 1e6)} MB)`);
} else console.warn('Kein Installer gebaut: Inno Setup fehlt unter tools\\InnoSetup.');
if (!clientId()) console.warn('Achtung: Es ist noch keine Twitch-Client-ID hinterlegt. Die Empfänger müssten selbst eine eintragen.');
