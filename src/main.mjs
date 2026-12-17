import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { FFMPEG, FFPROBE, MEDIAMTX, OWN, ROOT } from './paths.mjs';
import { about, newIngestKey, PORTS, settings, updateSettings } from './config.mjs';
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
import { Device } from './device.mjs';
import { Whisper } from './whisper.mjs';
import { qrSvg } from './qr.mjs';
import { irlProLink, moblinLink, moblinRemoteLink } from './links.mjs';
import { notify, sendPush, StateNotifier } from './push.mjs';
import { checkLine } from './router.mjs';
import { checkUpdate, installUpdate, updateStatus, VERSION, watchUpdates } from './update.mjs';
import { checkDir, defaultRecordDir, recordDir, Recorder } from './record.mjs';
import { Reports } from './report.mjs';
import { Chat } from './chat.mjs';
import { Health } from './health.mjs';
import { Crashes, Share } from './share.mjs';
import { Moments } from './moments.mjs';
import { anonymize, problemReport } from './problem.mjs';
import { decimal, lang, t } from './i18n.mjs';
import dgram from 'node:dgram';

const DASHBOARD = `http://localhost:${PORTS.dashboard}`;
const openInShell = (target) => { if (!process.env.STREAM_RELAY_NO_OPEN) spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); };
/** Eigenes Programmfenster, falls vorhanden, sonst der Browser. */
const openDashboard = () => {
  const exe = path.join(ROOT, 'StreamRelay.exe');
  if (process.env.STREAM_RELAY_NO_OPEN) return;
  if (fs.existsSync(exe)) spawn(exe, [], { detached: true, stdio: 'ignore' }).on('error', () => openInShell(DASHBOARD)).unref(); else openInShell(DASHBOARD);
};

if (![FFMPEG, FFPROBE, MEDIAMTX].every((f) => fs.existsSync(f))) {
  console.error(t`FFmpeg oder MediaMTX fehlt. Bitte start.bat benutzen oder "npm run setup" ausführen.`);
  process.exit(1);
}

const mixer = new Mixer({ nextItem: () => library.next(), stallMs: () => settings.fallbackSeconds * 1000 });
const output = new Output(mixer, () => settings.bitrate);
const ingest = new Ingest(mixer);
const device = new Device();
const twitch = new Twitch({ onLogin: () => { library.prepareStandby().catch(() => {}); library.sync(); share.check(twitch.user); } });
const share = new Share({ allowed: () => settings.shareName });
const crashes = new Crashes({ mode: () => settings.crashReports });
const privateNames = () => [os.userInfo().username, twitch.user?.name, twitch.user?.login, twitch.user?.id, settings.ingestKey, settings.pushTopic, settings.obsPassword, settings.phoneKey, device.city, device.wifi];
// Absturz: Bericht sichern, damit er beim nächsten Start (mit Zustimmung) an den Entwickler gehen kann
let crashed = false;
for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, (e) => {
  if (crashed) return; crashed = true;
  const err = anonymize(e?.stack || String(e), privateNames());
  try { console.error(e); log('error', t`Absturz: ${err.split('\n')[0]}`); } catch { /* weiter */ }
  let report = ''; try { report = problemReport(status(), privateNames()); } catch (x) { report = String(x); }
  crashes.save(err, VERSION, report);
  process.exit(1);
});
const library = new Library(twitch, () => mixer.refresh());
const recorder = new Recorder(mixer, (why) => notify(t`Aufnahme beendet`, why, { urgent: true, tag: 'warning' }));
const reports = new Reports();
/** Ob gerade jemand zusieht: eigener Stream läuft, OBS zeigt das Bild oder OBS sendet */
const onAir = () => output.state === 'live' || (settings.target === 'obs' && obs.viewers > 0) || !!health?.obs.stats?.streaming;
const whisper = new Whisper();
const moments = new Moments({ mixer, subtitles: async (file) => {
  const e = settings.subtitles;
  if (e === 'off' || !whisper.ready(e)) return '';
  const srt = path.join(os.tmpdir(), `stream-relay-${crypto.randomUUID()}.srt`);
  return (await whisper.transcribe(e, file, srt)) ? srt : '';
}, clip: async () => {
  if (!settings.momentTwitch || settings.target !== 'twitch' || settings.testMode || output.state !== 'live' || !twitch.can('clips:edit')) return null;
  return twitch.createClip();
} });
// Clips, die Zuschauer während des Streams erstellen, alle 2 Minuten als Moment übernehmen
let viewerSince = 0, viewerAt = 0, viewerBusy = false;
async function viewerClips(now) {
  if (!onAir()) { viewerSince = 0; return; }
  viewerSince ||= now - 60e3;
  if (!settings.moments || !settings.momentViewers || !twitch.user || viewerBusy || now - viewerAt < 120e3) return;
  viewerAt = now; viewerBusy = true;
  try {
    const clips = await twitch.clipsSince(viewerSince);
    await moments.viewerClips(clips, async (id, file) => {
      const url = (await twitch.clipDownloads([id])).get(id);
      if (!url?.startsWith('https://')) throw new Error(t`Twitch bietet den Clip nicht zum Herunterladen an.`);
      const r = await fetch(url, { signal: AbortSignal.timeout(120e3) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(file));
    });
  } catch (e) { log('warn', t`Zuschauer-Clips: ${e.message}`); } finally { viewerBusy = false; }
}
const INGEST = 'ingest.global-contribute.live-video.net';
const health = new Health({
  onAir, battery: () => device.status, outKbps: () => output.kbps, backlog: () => (output.running ? output.backlog : 0), phoneKbps: () => (ingest.info.connected ? ingest.info.kbps ?? 0 : null), viewers: () => twitch.live?.viewers ?? null,
  // Twitch führt den Stream nach über zwei Minuten noch immer nicht als live (im Testmodus ist das normal)
  twitchOff: (now) => settings.target === 'twitch' && !settings.testMode && output.state === 'live' && !!twitch.user && now - output.connectedAt > 150e3 && twitch.liveAt > output.connectedAt + 60e3 && !twitch.live,
  target: () => {
    if (settings.target === 'custom') { try { const u = new URL(settings.customUrl); if (/^rtmps?:$/.test(u.protocol)) return { host: u.hostname, port: Number(u.port) || (u.protocol === 'rtmps:' ? 443 : 1935) }; } catch { /* unten Twitch */ } }
    return { host: twitch.ingestHost || INGEST, port: 443 };
  },
});

mixer.on('switch', (to, why) => log(to === 'live' ? 'ok' : 'warn', `${to === 'live' ? t`Handy-Bild ist auf Sendung` : settings.clips ? t`Clips sind auf Sendung` : t`Handy-Bild ist aus`} (${why})`));
// Mit OBS: Fällt das Handy aus, auf die gewählte Szene umschalten und danach zurück
let sceneBack = '';
mixer.on('switch', async (to) => {
  const want = settings.obsFallbackScene, w = health.obs;
  if (!want || settings.target !== 'obs' || w.state !== 'on' || !w.stats?.streaming) return;
  try {
    if (to !== 'live' && w.scene !== want && w.scenes.includes(want)) { sceneBack = w.scene; await w.setScene(want); log('info', t`OBS-Szene „${want}“, bis das Handy wieder sendet`); }
    else if (to === 'live' && sceneBack && w.scene === want) { const back = sceneBack; sceneBack = ''; await w.setScene(back); log('ok', t`Zurück zur OBS-Szene „${back}“`); }
  } catch (e) { log('warn', t`OBS-Szene ließ sich nicht wechseln: ${e.message}`); }
});
mixer.on('fileError', (item, e) => { library.markBroken(item.id, t`Datei nicht lesbar`); log('warn', t`„${item.title}“ nicht abspielbar: ${e.message}`); });

// --- Live gehen -------------------------------------------------------------
let recordTried = false; // nach einem Fehler erst beim nächsten Stream wieder aufnehmen
let wentAway = 0, armed = true, lastPhone = Date.now(), liveAsked = false;

function startStream() {
  if (output.running) return;
  if (settings.target === 'obs') throw new Error(t`Das Ziel ist OBS. Live gehst du dort.`);
  if (settings.target === 'custom') {
    if (!settings.customUrl) throw new Error(t`Bitte in den Einstellungen eine Ziel-Adresse eintragen.`);
    output.start(async () => settings.customUrl);
  } else {
    if (!twitch.user) throw new Error(t`Bitte zuerst bei Twitch anmelden.`);
    output.start(() => twitch.ingestUrl(settings.testMode));
  }
  lastPhone = Date.now();
  log('info', settings.target === 'twitch' && settings.testMode ? t`Testübertragung startet (nicht öffentlich)` : t`Stream startet`);
}
async function stopStream(reason) {
  if (!output.running) return;
  log('info', t`Stream beendet${reason ? ` (${reason})` : ''}`);
  await output.stop();
}

// --- Steuerung aus dem Twitch-Chat ----------------------------------------------
/** 1 Std. 5 Min. für den Chat */
const duration = (ms) => { const m = Math.floor(ms / 60000), h = Math.floor(m / 60); return h ? t`${h} Std. ${m % 60} Min.` : t`${m} Min.`; };
const chat = new Chat({ twitch, onMessage: (e) => moments.chat(e), run: async (cmd, e) => {
  if (cmd === 'clip') {
    const m = moments.capture('chat', { by: e?.chatter_user_name });
    const clip = await moments.twitchClip(m.id);
    return clip?.url ? t`Moment gesichert: ${clip.url}` : t`Moment gesichert.`;
  }
  if (cmd === 'clips') { mixer.setMode('clips'); return settings.clips ? t`Kamera ausgeblendet, es laufen Clips.` : t`Kamera ausgeblendet.`; }
  if (cmd === 'camera') { mixer.setMode('auto'); return ingest.info.connected ? t`Das Handybild kommt gleich zurück.` : t`Das Handybild erscheint, sobald das Handy sendet.`; }
  if (cmd === 'skip') { if (mixer.active === 'live') return t`Gerade ist das Handybild zu sehen.`; mixer.skip(); return t`Nächster Clip.`; }
  if (cmd === 'live') { if (output.running) return t`Der Stream läuft schon.`; armed = false; startStream(); return t`Stream startet.`; }
  if (cmd === 'stop') { if (!output.running) return t`Es läuft kein Stream.`; armed = false; await stopStream(t`per Chat`); return t`Stream beendet.`; }
  if (cmd === 'uptime') {
    const obs = health.obs.stats, since = output.state === 'live' ? Date.now() - output.connectedAt : obs?.streaming ? obs.duration : 0;
    return since ? t`Der Stream läuft seit ${duration(since)}.` : t`Gerade läuft kein Stream.`;
  }
  if (cmd === 'bitrate') {
    const p = ingest.info, out = output.state === 'live' ? output.kbps : health.obs.stats?.streaming ? health.obs.stats.kbps : 0;
    return [out ? t`Zu Twitch: ${decimal(out / 1000)} Mbit/s` : t`Gerade läuft kein Stream`, p.connected ? t`vom Handy: ${decimal(p.kbps / 1000)} Mbit/s` : t`Handy nicht verbunden`].join(', ') + '.';
  }
  if (cmd === 'battery') {
    const d = device.status;
    if (!settings.phoneInfo || d.battery == null) return null;
    return d.charging ? t`Handy-Akku: ${d.battery} %, lädt gerade.` : t`Handy-Akku: ${d.battery} %.`;
  }
  if (cmd === 'where') { const p = device.place; return p ? t`Gerade in ${p}.` : null; }
  if (cmd === 'cliplist') {
    const urls = moments.status.list.filter((m) => m.clipUrl).slice(0, 3).map((m) => m.clipUrl);
    return urls.length ? t`Die letzten Clips: ${urls.join(' ')}` : t`Noch keine Clips aus diesem Stream.`;
  }
  const p = ingest.info;
  const phone = !p.connected ? t`Handy nicht verbunden` : p.weak ? t`Handysignal zu schwach: ${decimal(p.kbps / 1000)} Mbit/s` : t`Handy: ${decimal(p.kbps / 1000)} Mbit/s`;
  return `${phone}, ${mixer.active === 'live' ? t`im Bild ist die Kamera` : t`im Bild sind Clips`}.`;
} });
setInterval(() => chat.check(), 2000).unref();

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
  reports.tick({ running: output.running, view: mixer.active === 'live' ? 'live' : mixer.mode === 'clips' ? 'hidden' : mixer.weak ? 'weak' : 'lost',
    phone: ingest.info, viewers: twitch.live?.viewers, reconnects: output.reconnects, test: settings.target === 'twitch' && settings.testMode,
    health: health.current, alerts: health.alerts.map((a) => a.id) }, Date.now());
  moments.setOnAir(onAir());
  device.check();
  viewerClips(Date.now());
  // Kurz nach dem Verbindungsaufbau bei Twitch nachsehen, statt bis zu einer Minute zu warten
  if (output.state === 'live' && settings.target === 'twitch' && !liveAsked && Date.now() - output.connectedAt > 75e3) { liveAsked = true; twitch.checkLive(); }
  if (output.state !== 'live') liveAsked = false;
  const wantRecord = settings.record && output.running;
  if (!output.running) recordTried = false;
  if (wantRecord && !recorder.active && !recordTried) { recordTried = true; recorder.start(); } else if (!wantRecord && recorder.active) { recordTried = false; recorder.stop(); }
  const now = Date.now(), phone = ingest.info.connected && mixer.liveHealthy;
  if (phone) { lastPhone = now; wentAway = 0; } else wentAway ||= now;
  // Nach manuellem Stopp erst wieder automatisch starten, wenn das Handy eine Minute weg war
  if (!phone && now - wentAway > 60e3) armed = true;
  if (settings.autoStart && settings.target !== 'obs' && armed && phone && !output.running) {
    armed = false;
    try { startStream(); } catch (e) { log('error', t`Automatischer Start: ${e.message}`); }
  }
  if (settings.autoStopMinutes && output.running && now - lastPhone > settings.autoStopMinutes * 60e3) {
    stopStream(t`${settings.autoStopMinutes} min kein Signal vom Handy`);
    notify(t`Stream wurde beendet`, t`${settings.autoStopMinutes} Minuten lang kam kein Signal vom Handy.`, { urgent: true, tag: 'stop_button' });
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

/** Vorschau des Pausenbilds für die Einstellungen */
const still = (file) => new Promise((ok) => {
  const out = [], p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', '-f', 'mjpeg', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  p.stdout.on('data', (d) => out.push(d)); p.on('error', () => ok(null)); p.on('close', () => ok(out.length ? Buffer.concat(out) : null));
});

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
  if (!/^[a-z0-9.-]{1,253}$/i.test(host)) throw new Error(t`Ungültige Adresse`);
  if (kind === 'reach') return `http://${host}:${PORTS.rtmp}`;
  if (kind === 'moblin') return moblinLink(host, PORTS.srt, ingest.path);
  if (kind === 'moblinRemote') return moblinRemoteLink(`ws://${host}:${PORTS.phone}/moblin`, settings.phoneKey);
  if (kind === 'android') return `http://${host}:${PORTS.phone}/android/${settings.phoneKey}?akku=[battery]`;
  if (kind === 'irlpro') return irlProLink(host, PORTS.srt, ingest.path);
  throw new Error(t`Unbekannter Link`);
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
const standbyId = () => /standby-(\w+-\w+)\.flv$/.exec(library.standby)?.[1];
const status = () => ({
  now: Date.now(),
  output: {
    state: output.state, startedAt: output.startedAt, connectedAt: output.connectedAt, reconnects: output.reconnects,
    error: output.error, kbps: output.kbps, backlog: Number(output.backlog.toFixed(1)),
  },
  obs: { viewers: obs.viewers, url: `${DASHBOARD}/obs` },
  source: { active: mixer.active, mode: mixer.mode, since: mixer.switchedAt, item: mixer.current && { id: mixer.current.id, title: mixer.current.title, creator: mixer.current.creator } },
  phone: { ...ingest.info, healthy: mixer.liveHealthy, serverError: ingest.serverError, rejected: ingest.rejected && Date.now() - ingest.rejected.time < 120e3 ? ingest.rejected : null, reached: ingest.reached && Date.now() - ingest.reached.time < 600e3 ? ingest.reached.ip : null },
  connect: { addresses: addresses(), tailscale: tailscaleIp(), rtmp: PORTS.rtmp, srt: PORTS.srt, key: settings.ingestKey, path: ingest.path, phonePort: PORTS.phone, phoneKey: settings.phoneKey },
  device: device.status,
  whisper: { ...whisper.status(settings.subtitles), nvidia: encoderName() === 'NVIDIA NVENC' },
  twitch: twitch.status,
  crash: crashes.status,
  setup, about: about(), version: VERSION, update: updateStatus(),
  health: health.status, moments: { list: moments.status, can: moments.canCapture, dir: path.join(recordDir(), 'Momente') },
  chat: chat.status, record: { ...recorder.status, defaultDir: defaultRecordDir() }, report: reports.last, standby: { own: library.ownStandby, version: library.standby && standbyId() }, lang: lang(),
  clips: { list: library.list, busy: library.busy, error: library.error, syncedAt: library.syncedAt, folder: OWN },
  settings: { ...settings, ingestKey: undefined, phoneKey: undefined, obsPassword: undefined, obsPasswordSet: !!settings.obsPassword }, encoder: encoderName(), log: recent(),
});

const actions = {
  'line/check': async () => { setup.line = await checkLine(mainIp); },
  'firewall/check': () => firewall(checkFirewall),
  'firewall/open': () => firewall(openFirewall),
  // Nur auf Knopfdruck: ipify.org sieht dabei nichts außer der Adresse selbst
  publicip: async () => {
    const ip = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(8000) }).then((r) => r.text()).catch(() => '');
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error(t`Die öffentliche Adresse ließ sich nicht ermitteln.`);
    setup.publicIp = ip;
  },
  'update/check': () => checkUpdate(),
  'update/install': () => installUpdate(() => (output.running ? t`Beende zuerst den Stream.` : settings.target === 'obs' && obs.viewers ? t`OBS zeigt gerade dein Bild. Schließe zuerst OBS.` : '')),
  quit: () => { log('info', t`Stream Relay wird beendet`); setTimeout(shutdown, 300); }, // erst antworten, dann beenden
  'stream/start': () => { armed = false; startStream(); },
  'stream/stop': async () => { armed = false; await stopStream(); },
  mode: ({ mode }) => { if (!['auto', 'clips'].includes(mode)) throw new Error(t`Unbekannter Modus`); mixer.setMode(mode); },
  skip: () => mixer.skip(),
  'key/new': () => { newIngestKey(); ingest.restartServer(); log('info', t`Neuer Empfangsschlüssel erstellt. Bitte auch in der Handy-App ändern.`); },
  'twitch/login': ({ extra } = {}) => twitch.login(!!extra || settings.chat || settings.moments),
  'twitch/channel': () => twitch.loadChannel(),
  'twitch/channel/set': (c) => twitch.setChannel(c),
  'record/folder': () => { checkDir(recordDir()); openInShell(recordDir()); },
  'twitch/cancel': () => twitch.cancel(),
  'crash/send': async ({ always }) => { if (always) updateSettings({ crashReports: 'always' }); await crashes.submit(); },
  'crash/drop': ({ never }) => { if (never) updateSettings({ crashReports: 'never' }); crashes.drop(); },
  'twitch/logout': async () => { if (settings.target === 'twitch') await stopStream('abgemeldet'); await twitch.logout(); },
  'push/test': () => sendPush(t`Test von Stream Relay`, t`Push-Nachrichten funktionieren.`, { tag: 'white_check_mark' }),
  'clips/sync': () => { library.sync(); },
  'moments/capture': () => { moments.capture('button'); },
  'moments/short': ({ id }) => moments.short(String(id)),
  'moments/open': ({ id, what }) => openInShell(moments.path(String(id), what === 'short' ? 'short' : 'video')),
  'moments/remove': ({ id }) => moments.remove(String(id)),
  'whisper/install': () => { whisper.install(settings.subtitles); },
  'whisper/cancel': () => whisper.cancel(),
  'whisper/remove': ({ engine }) => whisper.remove(String(engine)),
  'moments/folder': () => { const d = path.join(recordDir(), 'Momente'); checkDir(d); openInShell(d); },
  'obs/password': ({ password }) => { updateSettings({ obsPassword: String(password ?? '') }); health.obs.reconnect(); },
  'clips/exclude': ({ id, excluded }) => library.setExcluded(id, !!excluded),
  'clips/folder': () => openInShell(OWN),
  settings: async (patch) => {
    if (output.running && ['target', 'customUrl', 'testMode'].some((k) => k in patch && patch[k] !== settings[k])) throw new Error(t`Ziel und Testmodus lassen sich nur ändern, wenn der Stream aus ist.`);
    if ('pushTopic' in patch) throw new Error(t`Das Thema wird automatisch vergeben.`);
    if ('phoneKey' in patch) throw new Error(t`Das Passwort für Handy-Infos wird automatisch vergeben.`);
    if ('ingestKey' in patch) throw new Error(t`Der Schlüssel wird über „Neuer Schlüssel“ geändert.`);
    if ('recordDir' in patch && patch.recordDir !== settings.recordDir) {
      if (recorder.active) throw new Error(t`Der Ordner lässt sich erst nach der Aufnahme ändern.`);
      if (patch.recordDir) checkDir(String(patch.recordDir));
    }
    if ('obsPassword' in patch) throw new Error(t`Das OBS-Passwort wird über „Passwort speichern“ geändert.`);
    const changed = updateSettings(patch);
    if (changed.includes('chat') || changed.includes('moments')) chat.check();
    if (changed.includes('shareName')) share.check(twitch.user);
    if (changed.includes('obsPort')) health.obs.reconnect();
    if (changed.includes('phoneWhere')) device.whereChanged();
    if (changed.includes('record')) recordTried = false;
    if (['standbyImage', 'standbyText', 'language'].some((k) => changed.includes(k))) library.prepareStandby().catch((e) => log('error', t`Pausenbild: ${e.message}`));
    if (changed.includes('language')) library.sync({ fetchTwitch: false });
    if (['height', 'fps', 'bitrate'].some((k) => changed.includes(k))) {
      log('info', t`Neues Bildformat: Clips werden neu vorbereitet`);
      library.items = []; library.standby = null;
      await library.prepareStandby();
      mixer.refresh({ restart: true }); ingest.restartLive(); output.restart();
      library.sync({ fetchTwitch: changed.some((k) => k.startsWith('clip')) });
    } else if (changed.includes('clips')) {
      log('info', settings.clips ? t`Clips eingeschaltet` : t`Clips ausgeschaltet`);
      mixer.refresh();
      if (!settings.clips) mixer.skip();
    } else if (['clipCount', 'clipDays', 'clipSource'].some((k) => changed.includes(k))) library.sync();
    else if (changed.includes('clipFrame')) library.sync({ fetchTwitch: false });
  },
};

const server = createServer({ status, preview, live: (res, headers, forObs) => streamLive(mixer, res, headers, forObs), link, qr: (q) => qrSvg(link(q)), actions,
  data: {
    categories: async (q) => ({ type: 'application/json; charset=utf-8', body: await twitch.categories(q.get('q')) }),
    problem: () => ({ type: 'text/plain; charset=utf-8', body: problemReport(status(), privateNames()) }),
    'moment.jpg': (q) => { const f = moments.thumbFile(q.get('id') ?? ''); return { type: 'image/jpeg', body: fs.existsSync(f) ? fs.readFileSync(f) : null }; },
    device: () => ({ type: 'application/json; charset=utf-8', body: JSON.stringify(device.status) }),
    crash: () => ({ type: 'text/plain; charset=utf-8', body: crashes.pending ? `${crashes.pending.error}\n\n${crashes.pending.report}` : '' }),
    // Verlauf für die Grafik; solange das Dashboard fragt, wird auch ohne Stream gemessen
    health: async (q) => { health.watch(); return { type: 'application/json; charset=utf-8', body: health.since(Number(q.get('since')) || 0) }; },
    'standby.jpg': async () => ({ type: 'image/jpeg', body: library.standby ? await still(library.standby) : null }),
  },
  uploads: {
    'standby/image': async (data) => { await library.setStandbyImage(data); updateSettings({ standbyImage: 'own' }); await library.prepareStandby(); },
  },
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(t`Stream Relay läuft bereits: ${DASHBOARD}`); openDashboard(); setTimeout(() => process.exit(0), 500); } else throw e;
});
server.listen(PORTS.dashboard, '127.0.0.1', async () => {
  log('info', t`Dashboard: ${DASHBOARD}`);
  if (!process.env.STREAM_RELAY_NO_BROWSER) openDashboard();
  watchUpdates(() => settings.updateCheck);
  health.start();
  await detectEncoder();
  await library.prepareStandby().catch((e) => log('error', t`Pausenbild: ${e.message}`));
  mixer.start();
  ingest.start();
  await twitch.init();
  share.check(twitch.user);
  crashes.start();
  library.prepareStandby().catch(() => {}); // jetzt ist das Profilbild bekannt
  recorder.finishOld();
  library.sync();
  setInterval(() => library.sync(), 6 * 3600e3);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await output.stop();
  reports.finish(); await recorder.stop();
  ingest.stop(); mixer.stop();
  process.exit(0);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, shutdown);
