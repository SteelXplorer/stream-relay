// Beendet ein laufendes Stream Relay vor Update oder Deinstallation. Code 2: es wird gerade gestreamt.
const url = `http://localhost:${Number(process.env.STREAM_RELAY_PORT) || 8787}`;
const status = () => fetch(`${url}/api/status`, { signal: AbortSignal.timeout(1500) }).then((r) => (r.ok ? r.json() : null), () => null);

const s = await status();
if (s?.output && s.source) {
  if (s.output.state !== 'off') process.exit(2);
  await fetch(`${url}/api/quit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  for (let i = 0; i < 40 && await status(); i++) await new Promise((r) => setTimeout(r, 250));
  if (await status()) process.exit(1);
  await new Promise((r) => setTimeout(r, 1000)); // Hilfsprogramme geben ihre Dateien frei
}
process.exit(0);
