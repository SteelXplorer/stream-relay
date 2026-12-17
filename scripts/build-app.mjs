// Übersetzt das Programmfenster (app/StreamRelay.cs) mit dem C#-Compiler, der zu Windows gehört.
// Braucht das WebView2-Paket von Microsoft unter tools\WebView2\pkg (nuget.org: Microsoft.Web.WebView2, entpackt).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../src/paths.mjs';

const PKG = path.join(ROOT, 'tools', 'WebView2', 'pkg');
const FILES = [['lib/net462/Microsoft.Web.WebView2.Core.dll', true], ['lib/net462/Microsoft.Web.WebView2.WinForms.dll', true], ['runtimes/win-x64/native/WebView2Loader.dll', false]];

/** Legt StreamRelay.exe samt WebView2-Dateien in dir ab. */
export function buildApp(dir = ROOT) {
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  for (const [f] of FILES) if (!fs.existsSync(path.join(PKG, f))) throw new Error(`Es fehlt ${path.join(PKG, f)}. Lade das Paket Microsoft.Web.WebView2 von nuget.org und entpacke es dorthin.`);
  execFileSync(csc, ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', `/win32icon:${path.join(ROOT, 'installer', 'app.ico')}`,
    ...FILES.filter(([, ref]) => ref).map(([f]) => `/reference:${path.join(PKG, f)}`), '/reference:System.Web.Extensions.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
    `/out:${path.join(dir, 'StreamRelay.exe')}`, path.join(ROOT, 'app', 'StreamRelay.cs')], { stdio: 'inherit' });
  for (const [f] of FILES) fs.copyFileSync(path.join(PKG, f), path.join(dir, path.basename(f)));
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) { buildApp(); console.log('Fertig: StreamRelay.exe'); }
