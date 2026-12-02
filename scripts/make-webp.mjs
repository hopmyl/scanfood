#!/usr/bin/env node
/**
 * WebP-сжатие фото блюд (аудит 2026-12-02: средний jpg 162KB → beige-заглушки на 1-2 сек).
 * Для каждого public/dishes/*.jpg создаёт .webp (ширина 800px, q80, ~35-60KB).
 * Запускается в prebuild перед каждой сборкой; пропускает уже актуальные (webp новее jpg).
 * Исходные jpg остаются — это фолбэк для DishImage.
 */
import { readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'public', 'dishes');

const sharp = (await import('sharp')).default;

const jpgs = readdirSync(DIR).filter((f) => /\.jpe?g$/i.test(f));
let made = 0;
let skipped = 0;
for (const jpg of jpgs) {
  const src = join(DIR, jpg);
  const dst = join(DIR, jpg.replace(/\.jpe?g$/i, '.webp'));
  if (existsSync(dst) && statSync(dst).mtimeMs >= statSync(src).mtimeMs) {
    skipped++;
    continue;
  }
  await sharp(src)
    .resize({ width: 800, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(dst);
  made++;
}
const totalKb = Math.round(
  jpgs.reduce((acc, f) => {
    const w = join(DIR, f.replace(/\.jpe?g$/i, '.webp'));
    return acc + (existsSync(w) ? statSync(w).size : 0);
  }, 0) / 1024,
);
console.log(`[make-webp] создано ${made}, актуальны ${skipped}, всего webp ≈ ${totalKb} KB (jpg было ≈ ${Math.round(jpgs.reduce((a, f) => a + statSync(join(DIR, f)).size, 0) / 1024)} KB)`);
