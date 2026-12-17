import { spawn } from 'node:child_process';
import { FFMPEG } from './paths.mjs';
import { settings } from './config.mjs';
import { AUDIO, encodeTag, FLV_HEADER, isConfig, isKey, VIDEO } from './flv.mjs';

/** Wie viele Browserquellen gerade zuschauen */
export const obs = { viewers: 0 };

/**
 * Schickt das laufende Programm als fragmentiertes MP4 an das Dashboard.
 * Es wird nur umverpackt, nicht neu kodiert: genau das Bild, das auch Twitch bekommt.
 */
export function streamLive(mixer, res, headers, forObs = false) {
  const video = mixer.config[VIDEO], audio = mixer.config[AUDIO];
  if (!video || !audio) return false;
  // Profil und Level stehen am Anfang der H.264-Konfiguration
  const codec = `avc1.${video.data.subarray(6, 9).toString('hex')}`;
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-fflags', '+nobuffer', '-analyzeduration', '500000', '-f', 'flv', '-i', 'pipe:0',
    '-map', '0:v', '-map', '0:a', '-c', 'copy', '-movflags', 'empty_moov+default_base_moof', '-frag_duration', '200000', '-flush_packets', '1', '-f', 'mp4', 'pipe:1'], { windowsHide: true });
  let base = null, counted = forObs;
  if (forObs) obs.viewers++;
  const close = () => { if (counted) { counted = false; obs.viewers--; } mixer.off('tag', onTag); p.kill(); res.end(); };
  const onTag = (t, ts) => {
    // Clips aus: OBS bekommt nur das Handybild. Dazwischen wartet die Verbindung, die Quelle ist durchsichtig.
    if (forObs && !settings.clips && mixer.active !== 'live') return base === null ? undefined : close();
    if (base === null) {
      if (!isKey(t)) return;
      base = ts;
      p.stdin.write(FLV_HEADER); p.stdin.write(encodeTag(video, 0)); p.stdin.write(encodeTag(audio, 0));
    } else if (isConfig(t)) return close(); // neues Format: der Browser verbindet sich neu
    if (res.writableLength > 2e7) return close(); // Browser liest nicht mehr mit
    p.stdin.write(encodeTag(t, ts - base));
  };
  res.writeHead(200, { ...headers, 'Content-Type': 'video/mp4', 'X-Codecs': `${codec},mp4a.40.2`, ...(forObs && !settings.clips && { 'X-Hide': '1' }) });
  res.flushHeaders();
  p.stdin.on('error', () => {}); p.stderr.resume();
  p.stdout.on('data', (d) => res.write(d));
  p.on('error', close); p.on('close', close); res.on('close', close);
  mixer.on('tag', onTag);
  return true;
}
