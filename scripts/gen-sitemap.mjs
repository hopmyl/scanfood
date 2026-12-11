#!/usr/bin/env node
/**
 * Генератор public/sitemap.xml (аудит 2026-12-02: сайт не индексируется).
 * Включает главную, служебные страницы и все опубликованные блюда.
 * Запускается в prebuild — новые блюда попадают в карту автоматически.
 * ВАЖНО: из-за GitHub Pages маршруты /dish/... отдаются со статусом 404
 * (SPA-фолбэк через 404.html). Для полной индексации лучше хостинг с
 * rewrite-правилами (Cloudflare Pages / Vercel) — вопрос к владельцу.
 *
 * Бандл dishes — через JS API esbuild (не spawn .bin/esbuild): на Windows
 * .bin/esbuild это .cmd, execFileSync даёт ENOENT.
 */
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const outDir = join(tmpdir(), 'scanfood-sitemap');
mkdirSync(outDir, { recursive: true });
const tmp = join(outDir, 'dishes.mjs');
await build({
  entryPoints: [resolve(ROOT, 'src/data/dishes.ts')],
  outfile: tmp,
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
});
const { DISHES } = await import(pathToFileURL(tmp).href);

const today = new Date().toISOString().slice(0, 10);
const SITE = 'https://scanrecipe.ru';

const pages = [
  { loc: `${SITE}/`, priority: '1.0' },
  { loc: `${SITE}/scan`, priority: '0.9' },
  { loc: `${SITE}/pro`, priority: '0.8' },
  { loc: `${SITE}/privacy`, priority: '0.3' },
  { loc: `${SITE}/offer`, priority: '0.3' },
  ...DISHES.map((d) => ({ loc: `${SITE}/dish/${d.id}`, priority: '0.7' })),
];

const xml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pages.map(
    (p) =>
      `  <url><loc>${p.loc}</loc><lastmod>${today}</lastmod><priority>${p.priority}</priority></url>`,
  ),
  '</urlset>',
  '',
].join('\n');

writeFileSync(resolve(ROOT, 'public/sitemap.xml'), xml, 'utf8');
console.log(`[gen-sitemap] ${pages.length} URL записано в public/sitemap.xml (${DISHES.length} блюд)`);
