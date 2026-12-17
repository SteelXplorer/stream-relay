import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { FFMPEG, FFPROBE, MEDIAMTX, OWN } from './paths.mjs';
import { about, clientId, newIngestKey, PORTS, setClientId, settings, updateSettings } from './config.mjs';
import { detectEncoder, encoderName } from './encoder.mjs';
import { encodeTag, FLV_HEADER, VIDEO } from './flv.mjs';
import { Mixer } from './mixer.mjs';
import { Output } from './output.mjs';
import { Ingest } from './ingest.mjs';
import { Twitch } from './twitch.mjs';
import { Library } from './clips.mjs';
import { createServer } from './server.mjs';
import { log, recent } from './log.mjs';
import { obs, streamLive } from './live.mjs';
import { checkFirewall, openFirewall } from './firewall.mjs';
import { qrSvg } from './qr.mjs';
import { irlProLink, moblinLink } from './links.mjs';
import { notify, sendPush, StateNotifier } from './push.mjs';
import { checkLine } from './router.mjs';
import { checkUpdate, installUpdate, updateStatus, VERSION, watchUpdates } from './update.mjs';
import dgram from 'node:dgram';

const DASHBOARD = `http://localhost:${PORTS.dashboard}`;
const openInShell = (target) => { if (!process.env.STREAM_RELAY_NO_OPEN) spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); };

if (![FFMPEG, FFPROBE, MEDIAMTX].every((f) => fs.existsSync(f))) {
  console.error('FFmpeg oder MediaMTX fehlt. Bitte start.bat benutzen oder "npm run setup" ausführen.');
  process.exit(1);
}

const mixer = new Mixer({ nextItem: () => library.next(), stallMs: () => settings.fallbackSeconds * 1000 });
const output = new Output(mixer, () => settings.bitrate);
const ingest = new Ingest(mixer);
const twitch = new Twitch({ onLogin: () => library.sync() });
const library = new Library(twitch, () => mixer.refresh());

mixer.on('switch', (to, why) => log(to === 'live' ? 'ok' : 'warn', `${to === 'live' ? 'Handy-Bild ist auf Sendung' : settings.clips ? 'Clips sind auf Sendung' : 'Handy-Bild ist aus'} (${why})`));
mixer.on('fileError', (item, e) => { library.markBroken(item.id, 'Datei nicht lesbar'); log('warn', `„${item.title}“ nicht abspielbar: ${e.message}`); });

// --- Live gehen -------------------------------------------------------------
let wentAway = 0, armed = true, lastPhone = Date.now();

function startStream() {
  if (output.running) return;
  if (settings.target === 'obs') throw new Error('Das Ziel ist OBS. Live gehst du dort.');
  if (settings.target === 'custom') {
    if (!settings.customUrl) throw new Error('Bitte in den Einstellungen eine Ziel-Adresse eintragen.');
    output.start(async () => settings.customUrl);
  } else {
    if (!twitch.user) throw new Error('Bitte zuerst bei Twitch anmelden.');
    output.start(() => twitch.ingestUrl(settings.testMode));
  }
  lastPhone = Date.now();
  log('info', settings.target === 'twitch' && settings.testMode ? 'Testübertragung startet (nicht öffentlich)' : 'Stream startet');
}
async function stopStream(reason) {
  if (!output.running) return;
  log('info', `Stream beendet${reason ? ` (${reason})` : ''}`);
  await output.stop();
}
const notifier = new StateNotifier();
/** Zustand aus Sicht der Zuschauer; null, solange es nichts zu melden gibt. */
function streamState() {
  if (settings.target === 'obs') { if (!obs.viewers) return null; } else {
    if (!output.running || !output.connectedAt) return null;
    if (output.state !== 'live') return 'offline';
  }
  if (mixer.active === 'live' || mixer.mode === 'clips') return 'live'; // bewusst ausgeblendet ist kein Ausfall
  return mixer.weak ? 'weak' : 'lost';
}
setInterval(() => {
  notifier.update(streamState(), Date.now());
  const now = Date.now(), phone = ingest.info.connected && mixer.liveHealthy;
  if (phone) { lastPhone = now; wentAway = 0; } else wentAway ||= now;
  // Nach manuellem Stopp erst wieder automatisch starten, wenn das Handy eine Minute weg war
  if (!phone && now - wentAway > 60e3) armed = true;
  if (settings.autoStart && settings.target !== 'obs' && armed && phone && !output.running) {
    armed = false;
    try { startStream(); } catch (e) { log('error', `Automatischer Start: ${e.message}`); }
  }
  if (settings.autoStopMinutes && output.running && now - lastPhone > settings.autoStopMinutes * 60e3) {
    stopStream(`${settings.autoStopMinutes} min kein Signal vom Handy`);
    notify('Stream wurde beendet', `${settings.autoStopMinutes} Minuten lang kam kein Signal vom Handy.`, { urgent: true, tag: 'stop_button' });
  }
}, 1000);

// --- Standbild für das Dashboard, falls das Live-Video nicht abspielbar ist ----
let shot = { key: null, img: null }, shooting = null;
function preview() {
  const key = mixer.lastKey, cfg = mixer.config[VIDEO];
  if (!key || !cfg) return null;
  if (shot.key === key) return shot.img;
  return (shooting ??= new Promise((ok) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'flv', '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=960:-2', '-q:v', '5', '-f', 'mjpeg', 'pipe:1'], { windowsHide: true });
    const out = [];
    p.stdin.on('error', () => {}); p.on('error', () => ok(null));
    p.stdout.on('data', (d) => out.push(d)); p.stderr.resume();
    p.on('close', () => { if (out.length) shot = { key, img: Buffer.concat(out) }; ok(shot.img); });
    p.stdin.end(Buffer.concat([FLV_HEADER, encodeTag(cfg, 0), encodeTag(key, 0)]));
  }).finally(() => { shooting = null; }));
}

// --- Einrichtung ---------------------------------------------------------------
const setup = { line: null, firewall: null, firewallError: '', publicIp: '' };
const STORES = { ios: 'https://apps.apple.com/app/moblin/id6466745933', android: 'https://play.google.com/store/apps/details?id=app.irlpro.android' };

/** Adresse des Netzwerks, über das der PC ins Internet geht. Es werden keine Daten gesendet. */
let mainIp = '';
function findMainIp() {
  const s = dgram.createSocket('udp4');
  s.on('error', () => s.close());
  s.connect(53, '1.1.1.1', () => { mainIp = s.address().address; s.close(); });
}
findMainIp(); setInterval(findMainIp, 30e3).unref();

/** Links und QR-Codes für das Handy. Der Schlüssel wird hier ergänzt und steht nie in der Anfrage. */
function link(q) {
  const kind = q.get('kind'), host = q.get('host') || '';
  if (Object.hasOwn(STORES, kind)) return STORES[kind];
  if (kind === 'push') return `ntfy://ntfy.sh/${settings.pushTopic}?display=Stream+Relay`;
  if (!/^[a-z0-9.-]{1,253}$/i.test(host)) throw new Error('Ungültige Adresse');
  if (kind === 'reach') return `http://${host}:${PORTS.rtmp}`;
  if (kind === 'moblin') return moblinLink(host, PORTS.srt, ingest.path);
  if (kind === 'irlpro') return irlProLink(host, PORTS.srt, ingest.path);
  throw new Error('Unbekannter Link');
}
async function firewall(fn) {
  setup.firewallError = '';
  try { setup.firewall = await fn(); } catch (e) { setup.firewallError = e.message; throw e; }
}

// --- Dashboard ----------------------------------------------------------------
function addresses() {
  const virtual = /vethernet|wsl|virtualbox|vmware|hyper-v|docker|loopback|bluetooth/i;
  return Object.entries(os.networkInterfaces()).filter(([n]) => !virtual.test(n))
    .flatMap(([name, a]) => a.filter((x) => x.family === 'IPv4' && !x.internal && !x.address.startsWith('169.254.')).map((x) => ({ name, ip: x.address })))
    .sort((a, b) => (b.ip === mainIp) - (a.ip === mainIp));
}
const tailscaleIp = () => addresses().find((a) => /tailscale/i.test(a.name))?.ip ?? null;
const status = () => ({
  now: Date.now(),
  output: {
    state: output.state, startedAt: output.startedAt, connectedAt: output.connectedAt, reconnects: output.reconnects,
    error: output.error, kbps: output.kbps, backlog: Number(output.backlog.toFixed(1)),
  },
  obs: { viewers: obs.viewers, url: `${DASHBOARD}/obs` },
  source: { active: mixer.active, mode: mixer.mode, since: mixer.switchedAt, item: mixer.current && { id: mixer.current.id, title: mixer.current.title, creator: mixer.current.creator } },
  phone: { ...ingest.info, healthy: mixer.liveHealthy, serverError: ingest.serverError, rejected: ingest.rejected && Date.now() - ingest.rejected.time < 120e3 ? ingest.rejected : null, reached: ingest.reached && Date.now() - ingest.reached.time < 600e3 ? ingest.reached.ip : null },
  connect: { addresses: addresses(), tailscale: tailscaleIp(), rtmp: PORTS.rtmp, srt: PORTS.srt, key: settings.ingestKey, path: ingest.path },
  twitch: twitch.status,
  setup, about: about(), version: VERSION, update: updateStatus(),
  clips: { list: library.list, busy: library.busy, error: library.error, syncedAt: library.syncedAt, folder: OWN },
  settings: { ...settings, ingestKey: undefined }, encoder: encoderName(), log: recent(),
});

const actions = {
  'line/check': async () => { setup.line = await checkLine(mainIp); },
  'firewall/check': () => firewall(checkFirewall),
  'firewall/open': () => firewall(openFirewall),
  // Nur auf Knopfdruck: ipify.org sieht dabei nichts außer der Adresse selbst
  publicip: async () => {
    const ip = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(8000) }).then((r) => r.text()).catch(() => '');
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('Die öffentliche Adresse ließ sich nicht ermitteln.');
    setup.publicIp = ip;
  },
  'update/check': () => checkUpdate(),
  'update/install': () => installUpdate(() => (output.running ? 'Beende zuerst den Stream.' : settings.target === 'obs' && obs.viewers ? 'OBS zeigt gerade dein Bild. Schließe zuerst OBS.' : '')),
  quit: () => { log('info', 'Stream Relay wird beendet'); setTimeout(shutdown, 300); }, // erst antworten, dann beenden
  'stream/start': () => { armed = false; startStream(); },
  'stream/stop': async () => { armed = false; await stopStream(); },
  mode: ({ mode }) => { if (!['auto', 'clips'].includes(mode)) throw new Error('Unbekannter Modus'); mixer.setMode(mode); },
  skip: () => mixer.skip(),
  'key/new': () => { newIngestKey(); ingest.restartServer(); log('info', 'Neuer Empfangsschlüssel erstellt. Bitte auch in der Handy-App ändern.'); },
  'twitch/login': () => twitch.login(),
  'twitch/cancel': () => twitch.cancel(),
  'twitch/logout': async () => { if (settings.target === 'twitch') await stopStream('abgemeldet'); await twitch.logout(); },
  'twitch/client': async ({ id }) => { const old = clientId(); setClientId(id?.trim?.()); if (old !== clientId() && twitch.user) await twitch.logout(); },
  'push/test': () => sendPush('Test von Stream Relay', 'Push-Nachrichten funktionieren.', { tag: 'white_check_mark' }),
  'clips/sync': () => { library.sync(); },
  'clips/exclude': ({ id, excluded }) => library.setExcluded(id, !!excluded),
  'clips/folder': () => openInShell(OWN),
  settings: async (patch) => {
    if (output.running && ['target', 'customUrl', 'testMode'].some((k) => k in patch && patch[k] !== settings[k])) throw new Error('Ziel und Testmodus lassen sich nur ändern, wenn der Stream aus ist.');
    if ('pushTopic' in patch) throw new Error('Das Thema wird automatisch vergeben.');
    if ('ingestKey' in patch) throw new Error('Der Schlüssel wird über „Neuer Schlüssel“ geändert.');
    const changed = updateSettings(patch);
    if (['height', 'fps', 'bitrate'].some((k) => changed.includes(k))) {
      log('info', 'Neues Bildformat: Clips werden neu vorbereitet');
      library.items = []; library.standby = null;
      await library.prepareStandby();
      mixer.refresh({ restart: true }); ingest.restartLive(); output.restart();
      library.sync({ fetchTwitch: changed.some((k) => k.startsWith('clip')) });
    } else if (changed.includes('clips')) {
      log('info', settings.clips ? 'Clips eingeschaltet' : 'Clips ausgeschaltet');
      mixer.refresh();
      if (!settings.clips) mixer.skip();
    } else if (['clipCount', 'clipDays', 'clipSource'].some((k) => changed.includes(k))) library.sync();
    else if (changed.includes('clipFrame')) library.sync({ fetchTwitch: false });
  },
};

const server = createServer({ status, preview, live: (res, headers, forObs) => streamLive(mixer, res, headers, forObs), link, qr: (q) => qrSvg(link(q)), actions });
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(`Stream Relay läuft bereits: ${DASHBOARD}`); openInShell(DASHBOARD); setTimeout(() => process.exit(0), 500); } else throw e;
});
server.listen(PORTS.dashboard, '127.0.0.1', async () => {
  log('info', `Dashboard: ${DASHBOARD}`);
  if (!process.env.STREAM_RELAY_NO_BROWSER) openInShell(DASHBOARD);
  watchUpdates(() => settings.updateCheck);
  await detectEncoder();
  await library.prepareStandby().catch((e) => log('error', `Pausenbild: ${e.message}`));
  mixer.start();
  ingest.start();
  await twitch.init();
  library.sync();
  setInterval(() => library.sync(), 6 * 3600e3);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await output.stop();
  ingest.stop(); mixer.stop();
  process.exit(0);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, shutdown);
