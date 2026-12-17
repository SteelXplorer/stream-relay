// Rahmen für Twitch-Clips: Titel oben, Video mit runden Ecken, darunter wer geclippt hat.
// Text läuft über libass: bricht selbst um und findet Ersatzschriften für Emojis und andere Alphabete.
import { locale, t as tr } from './i18n.mjs';

export const FRAME_VERSION = 1;

// Maße für 1920x1080, werden auf die eingestellte Auflösung umgerechnet
const BOX = { w: 1376, h: 774, y: 176 }, RADIUS = 22;

const clean = (s) => String(s ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\\/g, '＼').replace(/\{/g, '(').replace(/\}/g, ')').trim();
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export function clipFrame({ width, height, title, creator, createdAt }, { w, h, fps, color = '' }, assName) {
  const k = h / 1080, fit = Math.min(BOX.w / width, BOX.h / height);
  const vw = width * fit, vh = height * fit;
  const narrow = vw < 900; // Hochkant: Text mittig statt an den Videokanten
  const left = narrow ? 272 : (1920 - vw) / 2, top = BOX.y + (BOX.h - vh) / 2, bottom = top + vh;

  const t = clean(title) || 'Clip', size = t.length <= 44 ? 60 : t.length <= 100 ? 46 : 36;
  const date = createdAt && !Number.isNaN(Date.parse(createdAt)) ? new Date(createdAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const line = (style, align, x, y, text) => `Dialogue: 0,0:00:00.00,9:59:59.00,${style},,0,0,0,,{\\an${align}\\pos(${Math.round(x)},${Math.round(y)})\\fad(350,0)}${text}`;
  const by = `{\\c&HBDB5B0&}${tr`Geclippt von`} {\\c&H3CB1F0&\\fnSegoe UI Semibold}${clean(creator) || tr`Unbekannt`}`;
  const margin = Math.round(left);
  const style = (name, font, px) => `Style: ${name},${font},${px},&H00F4F1EF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,0,1.5,1,${margin},${margin},0,1`;
  const ass = ['[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style('Titel', 'Segoe UI Semibold', size), style('Info', 'Segoe UI', 40), '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...(narrow
      ? [line('Titel', 2, 960, top - 20, t), line('Info', 8, 960, bottom + 20, by)]
      : [line('Titel', 1, left, top - 20, t), line('Info', 7, left, bottom + 20, by), ...(date ? [line('Info', 9, 1920 - left, bottom + 20, `{\\c&HBDB5B0&}${date}`)] : [])]),
    ''].join('\n');

  const W = even(vw * k), H = even(vh * k), R = Math.round(RADIUS * k);
  const corner = (p, max) => `max(max(${R}-${p},${p}-(${max}-1-${R})),0)`;
  const filter = [
    `[0:v:0]${color}fps=${fps},setsar=1,split[a][b]`,
    // Hintergrund klein weichzeichnen und hochskalieren spart viel Rechenzeit
    `[a]scale=384:216:force_original_aspect_ratio=increase,crop=384:216,gblur=sigma=14,scale=${w}:${h}:flags=bicubic,drawbox=color=0x0d0f14@0.56:t=fill[bg]`,
    `color=black:s=${W}x${H}:r=1:d=1,format=gray,geq=lum='255*clip(${R}+0.5-hypot(${corner('X', 'W')},${corner('Y', 'H')}),0,1)',loop=loop=-1:size=1,fps=${fps}[mask]`,
    `[b]scale=${W}:${H},format=yuv420p[vid]`,
    '[vid][mask]alphamerge[fg]',
    `[bg][fg]overlay=${even((w - W) / 2)}:${even(top * k)}:shortest=1,ass=${assName},setsar=1,format=yuv420p[v]`,
  ].join(';');
  return { ass, filter };
}
