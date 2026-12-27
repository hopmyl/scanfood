/**
 * Автосчётчик рецептов в метатегах index.html (запуск в prebuild).
 * Честные числа: сколько блюд реально видно в каталоге (с фото) и сколько кухонь.
 * Раньше в index.html стояло «399» — размер базы, из-за чего описание разъехалось
 * с реальным каталогом (фидбек владельца 2026-12-06).
 * Запуск: node scripts/update-meta-count.mjs
 */
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const outDir = join(tmpdir(), 'scanfood-meta-count');
const outfile = join(outDir, 'dishes.mjs');
mkdirSync(outDir, { recursive: true });
await build({
  entryPoints: ['src/data/dishes.ts'],
  outfile,
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
});
const { DISHES } = await import(pathToFileURL(outfile).href);

const n = DISHES.length;
const cuisines = new Set(DISHES.map((d) => d.cuisine).filter(Boolean)).size;

/** Русская плюрализация: рецепт/рецепта/рецептов */
function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}
const word = plural(n, 'рецепт', 'рецепта', 'рецептов');
/** После «из» нужен родительный падеж: «из 521 рецепта», «из 523 рецептов» */
const genitive = plural(n, 'рецепта', 'рецептов', 'рецептов');

const htmlPath = 'index.html';
let html = readFileSync(htmlPath, 'utf8');

const before = html;
// «из 399 рецептов 10 кухонь» / «399 рецептов 10 кухонь» → актуальные числа
// (\w в JS не покрывает кириллицу — нужен явный класс)
html = html.replace(/из \d+ рецепт[а-яё]*/g, `из ${n} ${genitive}`);
html = html.replace(/(?<!из )\b\d+ рецепт[а-яё]*(?=\s+\d+ кухонь)/g, `${n} ${word}`);

if (html === before) {
  console.log(`[meta-count] замены не потребовались (уже ${n} ${word}, ${cuisines} кухонь)`);
} else {
  writeFileSync(htmlPath, html);
  console.log(`[meta-count] index.html обновлён: ${n} ${word}, ${cuisines} кухонь`);
}
