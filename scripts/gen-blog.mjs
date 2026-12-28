#!/usr/bin/env node
/**
 * Генератор src/data/blog-posts.generated.ts из content/blog/*.md.
 * Включает только статьи со status: approved | published и date <= сегодня (МСК).
 * Запускается в prebuild и в ежедневном workflow dzen-daily.yml.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOG_DATA_OUT, loadBlogPosts, todayMoscow } from './blog-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const dateIdx = argv.indexOf('--date');
const asOfDate = dateIdx >= 0 && argv[dateIdx + 1] ? argv[dateIdx + 1] : todayMoscow();

const posts = loadBlogPosts({ root: ROOT, includeDrafts: false, asOfDate });
const publicPosts = posts.map(({ body: _b, status: _s, sourceFile: _f, ...rest }) => rest);

const out = `/* Автогенерация: scripts/gen-blog.mjs (не редактировать вручную).
 * Опубликовано статей на ${asOfDate}: ${publicPosts.length}
 */
export interface BlogPost {
  slug: string;
  title: string;
  date: string;
  description: string;
  cover: string;
  tags: string[];
  relatedDishes: string[];
  readTime: number;
  html: string;
}

export const BLOG_POSTS: BlogPost[] = ${JSON.stringify(publicPosts, null, 2)};
`;

const outPath = resolve(ROOT, BLOG_DATA_OUT);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, out, 'utf8');
console.log(`[gen-blog] ${publicPosts.length} статей (<= ${asOfDate}) → ${BLOG_DATA_OUT}`);
