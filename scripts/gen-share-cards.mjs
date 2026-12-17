#!/usr/bin/env node
/**
 * JPEG-карточки рецептов для Open Graph и кнопки «Поделиться».
 * Пишет dist/share-cards/<id>.jpg после vite build.
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDishes } from './load-dishes.mjs';
import { renderShareCardJpeg } from './share-card-render.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distRoot = resolve(ROOT, 'dist');
const outDir = resolve(distRoot, 'share-cards');
const only = process.argv.includes('--only')
  ? process.argv[process.argv.indexOf('--only') + 1]
  : '';

if (!existsSync(distRoot) && !only) {
  console.error('[gen-share-cards] нет dist/ — сначала vite build');
  process.exit(1);
}

const { DISHES } = await loadDishes();
const dishes = only ? DISHES.filter((d) => d.id === only) : DISHES;
if (only && dishes.length === 0) {
  console.error(`[gen-share-cards] нет блюда ${only}`);
  process.exit(1);
}

if (!only) {
  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
}

let overflow = 0;
for (const dish of dishes) {
  const dest = only
    ? resolve(ROOT, 'dist/share-cards', `${dish.id}.jpg`)
    : resolve(outDir, `${dish.id}.jpg`);
  mkdirSync(dirname(dest), { recursive: true });
  const result = await renderShareCardJpeg(dish, dest);
  if (result.overflow) {
    overflow++;
    console.warn(`[gen-share-cards] тесно на карточке ${dish.id}, низ ${result.contentBottom}`);
  }
}

console.log(`[gen-share-cards] ${dishes.length} карточек → ${only ? dishes[0].id : 'dist/share-cards'}${overflow ? `, тесных: ${overflow}` : ''}`);
