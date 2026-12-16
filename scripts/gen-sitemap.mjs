#!/usr/bin/env node
/**
 * Генератор public/sitemap.xml (аудит 2026-12-02: сайт не индексируется).
 * Включает главную, служебные страницы и все опубликованные блюда.
 * Запускается в prebuild — новые блюда попадают в карту автоматически.
 * Страницы блюд: dist/dish/<id>.html → URL /dish/<id> на GitHub Pages (gen-dish-pages.mjs).
 *
 * Бандл dishes — через JS API esbuild (не spawn .bin/esbuild): на Windows
 * .bin/esbuild это .cmd, execFileSync даёт ENOENT.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadDishes } from './load-dishes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { DISHES } = await loadDishes();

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
