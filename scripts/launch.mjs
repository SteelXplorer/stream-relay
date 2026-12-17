// Startet Stream Relay ohne Fenster im Hintergrund und meldet Startfehler im noch offenen Fenster.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA, ROOT } from '../src/paths.mjs';
import { PORTS } from '../src/config.mjs';
import { t } from '../src/i18n.mjs';

// Nach einem Update ist das Dashboard schon offen und lädt sich selbst neu
if (process.argv.includes('--ohne-browser')) process.env.STREAM_RELAY_NO_BROWSER = '1';
const url = `http://localhost:${PORTS.dashboard}`;
const running = () => fetch(`${url}/api/status`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);

if (await running()) {
  console.log(t`Stream Relay läuft bereits, das Dashboard wird geöffnet.`);
  const exe = path.join(ROOT, 'StreamRelay.exe');
  if (!process.env.STREAM_RELAY_NO_OPEN && !process.env.STREAM_RELAY_NO_BROWSER) spawn(fs.existsSync(exe) ? exe : 'explorer.exe', fs.existsSync(exe) ? [] : [url], { detached: true, stdio: 'ignore' }).unref();
} else {
  console.log(t`Stream Relay startet ...`);
  const file = path.join(DATA, 'stream-relay.log');
  try { fs.renameSync(file, `${file}.alt`); } catch { /* erster Start */ }
  const out = fs.openSync(file, 'a');
  const child = spawn(process.execPath, ['src/main.mjs'], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
  let ended = false;
  child.on('exit', () => { ended = true; }); child.on('error', () => { ended = true; });
  let ok = false;
  for (let i = 0; i < 60 && !ok && !ended; i++) { await new Promise((r) => setTimeout(r, 250)); ok = await running(); }
  child.unref();
  if (!ok) {
    console.error(t`Der Start hat nicht geklappt. Meldungen (${file}):\n\n${fs.readFileSync(file, 'utf8').slice(-3000)}`);
    process.exit(1);
  }
}
process.exit(0);
