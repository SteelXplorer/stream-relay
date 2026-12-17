import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FFMPEG, FFPROBE } from './paths.mjs';
import { settings } from './config.mjs';
import { log } from './log.mjs';
import { clipFrame } from './frame.mjs';
import { t } from './i18n.mjs';

const ENCODERS = {
  h264_nvenc: ['-preset', 'p4', '-rc', 'cbr', '-no-scenecut', '1', '-forced-idr', '1'],
  h264_qsv: ['-preset', 'veryfast'],
  h264_amf: ['-quality', 'speed', '-rc', 'cbr'],
  libx264: ['-preset', 'veryfast', '-tune', 'zerolatency', '-sc_threshold', '0'],
};
const NAMES = { h264_nvenc: 'NVIDIA NVENC', h264_qsv: 'Intel Quick Sync', h264_amf: 'AMD AMF', libx264: 'CPU (x264)' };
let encoder = 'libx264';
export const encoderName = () => NAMES[encoder];

const size = () => [settings.height === 1080 ? 1920 : 1280, settings.height];

function videoArgs(name = encoder) {
  const { fps, bitrate } = settings;
  return ['-c:v', name, ...ENCODERS[name], '-profile:v', 'high', '-b:v', `${bitrate}k`, '-maxrate', `${bitrate}k`,
    '-bufsize', `${bitrate}k`, '-g', String(fps * 2), '-bf', '0'];
}
/**
 * Bringt die Farben auf BT.709. Ohne Angabe gilt wie in jedem Player: HD ist BT.709, SD ist BT.601.
 * Eine einheitliche Kennzeichnung ist wichtig, weil der Player sonst bei jedem Clipwechsel neu ansetzt.
 */
export function toBt709({ matrix, height } = {}) {
  const from = /^(smpte170m|bt470bg)$/.test(matrix) ? 'bt601' : /^bt2020/.test(matrix) ? 'bt2020' : matrix === 'bt709' || !(height < 720) ? 'bt709' : 'bt601';
  return `scale=in_color_matrix=${from}:out_color_matrix=bt709:out_range=tv,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709,`;
}
const LABEL = 'h264_metadata=video_format=5:video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1';
/** Alle Quellen laufen durch dieselben Ausgabe-Parameter, damit sie austauschbar sind. */
export function outputArgs(overlay = '') {
  const [w, h] = size();
  return [
    '-vf', `${overlay}scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${settings.fps},format=yuv420p`,
    ...codecArgs(),
  ];
}
function codecArgs() {
  return [...videoArgs(), '-bsf:v', LABEL, '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-af', 'aresample=48000:async=1000',
    '-map_metadata', '-1', '-flvflags', 'no_duration_filesize', '-f', 'flv',
  ];
}
export const SILENCE = ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
export const profileId = () => crypto.createHash('sha1').update(JSON.stringify(outputArgs())).digest('hex').slice(0, 10);

export function runFfmpeg(args, { low = false, signal, cwd } = {}) {
  return new Promise((ok, no) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], signal, cwd });
    if (low && p.pid) try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* nicht kritisch */ }
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
    p.on('error', no);
    p.on('close', (c) => (c === 0 ? ok() : no(new Error(err.trim().split('\n').pop() || `ffmpeg Code ${c}`))));
  });
}
export const probe = (file, options = []) => new Promise((ok, no) => {
  execFile(FFPROBE, ['-v', 'error', ...options, '-show_entries', 'stream=codec_type,width,height,color_space:format=duration', '-of', 'json', file], { windowsHide: true, timeout: 20000 }, (e, out) => {
    if (e) return no(new Error(t`Datei ist kein lesbares Video`));
    const j = JSON.parse(out), has = (type) => (j.streams || []).some((s) => s.codec_type === type), v = j.streams?.find((s) => s.codec_type === 'video');
    ok({ video: has('video'), audio: has('audio'), duration: Number(j.format?.duration) || 0, width: v?.width, height: v?.height, matrix: v?.color_space });
  });
});

export async function detectEncoder() {
  for (const name of Object.keys(ENCODERS)) {
    try {
      await runFfmpeg(['-f', 'lavfi', '-i', 'color=black:s=1280x720:r=30:d=0.3', '-pix_fmt', 'yuv420p', ...videoArgs(name), '-f', 'null', '-']);
      encoder = name; break;
    } catch { /* nächsten Encoder versuchen */ }
  }
  log('info', t`Video-Encoder: ${encoderName()}`);
}

/** Wandelt ein Video einmalig ins Sendeformat um; danach kostet das Abspielen kaum Rechenzeit. */
export async function normalize(input, output, signal, info) {
  const p = await probe(input);
  if (!p.video) throw new Error(t`Datei enthält kein Bild`);
  if (info) {
    const [w, h] = size(), dir = path.dirname(output), name = `${path.basename(output).replace(/\W/g, '_')}.ass`;
    const { ass, filter } = clipFrame({ ...info, width: p.width, height: p.height }, { w, h, fps: settings.fps, color: toBt709(p) }, name);
    fs.writeFileSync(path.join(dir, name), ass);
    try {
      // cwd statt vollem Pfad: Laufwerksbuchstaben und Leerzeichen stören in Filterangaben
      await runFfmpeg(['-y', '-i', input, ...SILENCE, '-filter_complex', filter, '-map', '[v]', '-map', p.audio ? '0:a:0' : '1:a:0', '-shortest', ...codecArgs(), output], { low: true, signal, cwd: dir });
    } finally { fs.rmSync(path.join(dir, name), { force: true }); }
    return;
  }
  await runFfmpeg(['-y', '-i', input, ...SILENCE, '-map', '0:v:0', '-map', p.audio ? '0:a:0' : '1:a:0', '-shortest', ...outputArgs(toBt709(p)), output], { low: true, signal });
}
/** Pausenbild: eigenes Bild ganzflächig, sonst Text mit rundem Profilbild darüber, falls vorhanden. */
export async function makeStandby(output, { image, avatar, text }) {
  const [w, h] = size(), dir = path.dirname(output), name = path.basename(output).replace(/\W/g, '_'), txt = `${name}.txt`, png = path.join(dir, `${name}.png`);
  const bg = ['-f', 'lavfi', '-i', `color=0x14161c:s=${w}x${h}:r=1:d=1,format=rgb24`], one = ['-frames:v', '1', '-update', '1', png];
  const d = Math.round((h * 0.3) / 2) * 2, top = Math.round(h * 0.23);
  // Der Text kommt aus einer Datei, damit Sonderzeichen keine Filterangaben sein können
  const draw = (y) => `drawtext=fontfile='C\\:/Windows/Fonts/segoeui.ttf':textfile=${txt}:expansion=none:fontcolor=0xF2EFE8:fontsize=min(h/14\\,h/14*w*0.88/max(tw\\,1)):x=(w-tw)/2:y=${y}`;
  const tries = [
    image && ['-i', image, '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=0x14161c,format=rgb24`, ...one],
    avatar && [...bg, '-i', avatar, '-filter_complex', `[1:v]scale=${d}:${d}:force_original_aspect_ratio=increase:flags=lanczos,crop=${d}:${d},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(${d / 2}-hypot(X-${d / 2}+0.5,Y-${d / 2}+0.5)+0.5,0,1)'[a];[0:v][a]overlay=(W-w)/2:${top}:format=rgb,${draw(top + d + Math.round(h * 0.07))}`, ...one],
    [...bg, '-vf', draw('(h-th)/2'), ...one],
    [...bg, ...one],
  ].filter(Boolean);
  fs.writeFileSync(path.join(dir, txt), text);
  try {
    for (const [i, args] of tries.entries()) {
      try { await runFfmpeg(['-y', ...args], { cwd: dir }); break; } catch (e) { if (i === tries.length - 1) throw e; log('warn', t`Pausenbild: ${e.message}`); }
    }
    await runFfmpeg(['-y', '-loop', '1', '-framerate', String(settings.fps), '-i', png, ...SILENCE, '-map', '0:v', '-map', '1:a', '-t', '10', ...outputArgs(toBt709({ matrix: 'bt709' })), output]);
  } finally { for (const f of [path.join(dir, txt), png]) fs.rmSync(f, { force: true }); }
}
