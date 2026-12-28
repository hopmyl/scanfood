#!/usr/bin/env node
/**
 * Генератор public/sitemap.xml (аудит 2026-12-02: сайт не индексируется).
 * Включает главную, служебные страницы, блог и все опубликованные блюда.
 * Запускается в prebuild — новые блюда и статьи попадают в карту автоматически.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadDishes } from './load-dishes.mjs';
import { loadBlogPosts, todayMoscow } from './blog-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { DISHES } = await loadDishes();
const blogPosts = loadBlogPosts({ root: ROOT, includeDrafts: false, asOfDate: todayMoscow() });

const today = new Date().toISOString().slice(0, 10);
const SITE = 'https://scanrecipe.ru';

const pages = [
  { loc: `${SITE}/`, priority: '1.0', lastmod: today },
  { loc: `${SITE}/scan`, priority: '0.9', lastmod: today },
  { loc: `${SITE}/blog`, priority: '0.8', lastmod: blogPosts[0]?.date || today },
  { loc: `${SITE}/pro`, priority: '0.8', lastmod: today },
  { loc: `${SITE}/privacy`, priority: '0.3', lastmod: today },
  { loc: `${SITE}/offer`, priority: '0.3', lastmod: today },
  ...blogPosts.map((p) => ({ loc: `${SITE}/blog/${p.slug}`, priority: '0.8', lastmod: p.date || today })),
  ...DISHES.map((d) => ({ loc: `${SITE}/dish/${d.id}`, priority: '0.7', lastmod: today })),
];

const xml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pages.map(
    (p) =>
      `  <url><loc>${p.loc}</loc><lastmod>${p.lastmod}</lastmod><priority>${p.priority}</priority></url>`,
  ),
  '</urlset>',
  '',
].join('\n');

writeFileSync(resolve(ROOT, 'public/sitemap.xml'), xml, 'utf8');
console.log(
  `[gen-sitemap] ${pages.length} URL записано в public/sitemap.xml (${blogPosts.length} статей блога, ${DISHES.length} блюд)`,
);
