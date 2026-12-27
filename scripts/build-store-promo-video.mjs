#!/usr/bin/env node
/**
 * Build the optional caption-led Chrome Web Store promo-video candidate from
 * the committed visual pack. Chrome Web Store accepts a YouTube URL, not this
 * file directly; the MP4 is the reviewed upload source.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORE = path.join(ROOT, 'marketing', 'store');
const OUTPUT = path.join(STORE, 'promo.mp4');
const inputs = [
  ['promo-marquee.png', '4.5'],
  ['screenshots/eye-icons-gmail.png', '5'],
  ['screenshots/link-warning.png', '5'],
  ['screenshots/report.png', '4.5'],
  ['screenshots/popup.png', '4.5'],
  ['screenshots/onboarding.png', '4.5'],
];

for (const [relative] of inputs) {
  const file = path.join(STORE, relative);
  if (!fs.existsSync(file)) {
    console.error(`store-promo-video: missing input ${path.relative(ROOT, file)}`);
    process.exit(1);
  }
}

const filter = [
  '[0:v]scale=1280:512,pad=1280:720:0:104:color=0x081522,format=yuv420p,fps=30[v0]',
  '[1:v]scale=1152:720,pad=1280:720:64:0:color=0x081522,format=yuv420p,fps=30[v1]',
  '[2:v]scale=1152:720,pad=1280:720:64:0:color=0x081522,format=yuv420p,fps=30[v2]',
  '[3:v]scale=1152:720,pad=1280:720:64:0:color=0x081522,format=yuv420p,fps=30[v3]',
  '[4:v]scale=1152:720,pad=1280:720:64:0:color=0x081522,format=yuv420p,fps=30[v4]',
  '[5:v]scale=1152:720,pad=1280:720:64:0:color=0x081522,format=yuv420p,fps=30[v5]',
  '[v0][v1]xfade=transition=fade:duration=0.6:offset=3.9[x1]',
  '[x1][v2]xfade=transition=fade:duration=0.6:offset=8.3[x2]',
  '[x2][v3]xfade=transition=fade:duration=0.6:offset=12.7[x3]',
  '[x3][v4]xfade=transition=fade:duration=0.6:offset=16.6[x4]',
  '[x4][v5]xfade=transition=fade:duration=0.6:offset=20.5[v]',
].join(';');

const args = ['-y'];
for (const [relative, duration] of inputs) {
  args.push('-loop', '1', '-t', duration, '-i', path.join(STORE, relative));
}
args.push(
  '-filter_complex',
  filter,
  '-map',
  '[v]',
  '-an',
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-crf',
  '20',
  '-pix_fmt',
  'yuv420p',
  '-movflags',
  '+faststart',
  OUTPUT,
);

const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg';
const result = spawnSync(ffmpeg, args, { cwd: ROOT, stdio: 'inherit' });
if (result.error) {
  console.error(
    `store-promo-video: cannot run ${ffmpeg}: ${result.error.message}. Set FFMPEG_BIN to the ffmpeg executable.`,
  );
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);

const bytes = fs.statSync(OUTPUT).size;
if (bytes > 30 * 1024 * 1024) {
  console.error(`store-promo-video: ${bytes} bytes exceeds the 30 MB source budget`);
  process.exit(1);
}
console.log(
  `store-promo-video: wrote ${path.relative(ROOT, OUTPUT)} (1280×720, 24.97 s, ${bytes} bytes)`,
);
