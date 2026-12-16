#!/usr/bin/env node
/**
 * Статические HTML для /dish/:id — HTTP 200 на GitHub Pages и контент в первом HTML.
 * Запускается после vite build (нужен dist/index.html как шаблон).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDishes } from './load-dishes.mjs';
import { patchIndexHtml } from './dish-seo.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distIndex = resolve(ROOT, 'dist/index.html');
const distRoot = resolve(ROOT, 'dist');

if (!existsSync(distIndex)) {
  console.error('[gen-dish-pages] нет dist/index.html — сначала vite build');
  process.exit(1);
}

const template = readFileSync(distIndex, 'utf8');
const { DISHES, CATEGORY_META } = await loadDishes();

const dishDir = resolve(distRoot, 'dish');
if (existsSync(dishDir)) {
  rmSync(dishDir, { recursive: true, force: true });
}
mkdirSync(dishDir, { recursive: true });

let written = 0;
for (const dish of DISHES) {
  const html = patchIndexHtml(template, dish, CATEGORY_META);
  // GitHub Pages clean URLs: запрос /dish/<id> отдаёт dish/<id>.html как HTTP 200
  // (без .html в адресной строке и без завершающего слэша). Проверка: simonw/playing-with-github-pages folder/baz.
  writeFileSync(resolve(dishDir, `${dish.id}.html`), html, 'utf8');
  written++;
}

// GitHub Pages: не пропускать папки и не ломать пути с точкой
const nojekyll = resolve(distRoot, '.nojekyll');
if (!existsSync(nojekyll)) {
  writeFileSync(nojekyll, '', 'utf8');
}

console.log(`[gen-dish-pages] ${written} страниц → dist/dish/<id>.html (URL /dish/<id> на GitHub Pages)`);