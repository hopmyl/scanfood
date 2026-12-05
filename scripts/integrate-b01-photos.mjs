#!/usr/bin/env node
/**
 * Интеграция двух недостающих фото партии B01 «Говядина × 30»
 * (фото прислал владелец 2026-12-06: carne-asada, japchae-beef).
 * Исходники — прямоугольные 3:2, формат карточек — квадрат 1536×1536:
 * кадрируем по «вниманию» (subject в кадре), сохраняем jpg (webp сделает make-webp.mjs в prebuild).
 */
import { statSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'public', 'dishes');

const JOBS = [
  // upload-файл → id блюда (рецепты уже в src/data/dishes-beef.ts, фото ждали последними)
  { src: join(ROOT, 'upload', '1796498175363.jpg'), id: 'carne-asada' },
  { src: join(ROOT, 'upload', '1796498146402.jpg'), id: 'japchae-beef' },
];

for (const { src, id } of JOBS) {
  const dst = join(DIR, `${id}.jpg`);
  const meta = await sharp(src).metadata();
  const min = Math.min(meta.width, meta.height);
  await sharp(src)
    .resize(1536, 1536, { fit: 'cover', position: sharp.strategy.attention })
    .jpeg({ quality: 88, mozjpeg: true })
    .toFile(dst);
  const kb = Math.round(statSync(dst).size / 1024);
  console.log(`${id}: ${meta.width}x${meta.height} → 1536x1536, ${kb} KB, min-сторона ${min}`);
  if (kb < 20) throw new Error(`${id}: файл меньше 20 KB — попадёт под отсечку манифеста`);
}
console.log('OK — фото на месте, дальше prebuild сам обновит манифест/webp/счётчик');
