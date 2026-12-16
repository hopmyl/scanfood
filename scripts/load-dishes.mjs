/**
 * Загрузка каталога DISHES из src/data/dishes.ts (esbuild bundle во временный файл).
 * Общий вход для gen-sitemap.mjs и gen-dish-pages.mjs.
 */
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function loadDishes() {
  const outDir = join(tmpdir(), 'scanfood-dishes-bundle');
  mkdirSync(outDir, { recursive: true });
  const tmp = join(outDir, `dishes-${Date.now()}.mjs`);
  await build({
    entryPoints: [resolve(ROOT, 'src/data/dishes.ts')],
    outfile: tmp,
    bundle: true,
    format: 'esm',
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(tmp).href);
  return mod;
}