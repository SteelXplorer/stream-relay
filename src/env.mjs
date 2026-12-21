// Liest Geheimnisse aus einer .env im Programmordner (nie im Repo, siehe .gitignore).
// Schon gesetzte Umgebungsvariablen gewinnen. Tests mit eigener App-Konfiguration lesen keine .env,
// damit sie nie an echte Webhooks senden.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.mjs';

export function loadEnv(file = path.join(ROOT, '.env')) {
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

if (!process.env.STREAM_RELAY_APP_CONFIG) loadEnv();
