import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = path.join(ROOT, 'bin');
const exe = (n) => path.join(BIN, process.platform === 'win32' ? `${n}.exe` : n);
export const FFMPEG = exe('ffmpeg');
export const FFPROBE = exe('ffprobe');
export const MEDIAMTX = exe('mediamtx');

// Persönliche Daten liegen bewusst NICHT im Programmordner, damit man den
// Ordner weitergeben kann, ohne dabei das eigene Twitch-Login zu verschicken.
export const DATA = process.env.STREAM_RELAY_DATA || path.join(os.homedir(), '.stream-relay');
export const CLIPS = path.join(DATA, 'clips');
export const CACHE = path.join(DATA, 'cache');
export const STANDBY = path.join(DATA, 'pausenbild');
export const OWN = path.join(DATA, 'eigene-videos');
for (const d of [DATA, CLIPS, CACHE, STANDBY, OWN]) fs.mkdirSync(d, { recursive: true });
