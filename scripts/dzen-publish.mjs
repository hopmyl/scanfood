#!/usr/bin/env node
/**
 * Публикация статей блога и рецептов дня в Яндекс Дзен через официальную RSS-ленту.
 *
 * Публичного publisher API / токена Дзена нет. Рабочий путь:
 *   content/blog/*.md + полные рецепты дня → public/dzen-feed.xml → Студия «Свой сайт» + RSS
 *
 * Использование:
 *   node scripts/dzen-publish.mjs                     # лента на сегодня, mode=draft
 *   node scripts/dzen-publish.mjs --date 2026-12-28
 *   node scripts/dzen-publish.mjs --items 10          # окно дат для рецептов (≥10 для первой заявки Дзена)
 *   node scripts/dzen-publish.mjs --mode publish      # без native-draft (сразу на канал)
 *   node scripts/dzen-publish.mjs --dry-run           # только stdout/сводка, файл не писать
 *
 * Режим: --mode draft|publish или env DZEN_PUBLISH_MODE.
 * Важно: в ленту попадают только бесплатные рецепты с заполненными ingredients и steps
 * (PRO-блюда с пустыми полями в публичном бандле отфильтровываются).
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadDishes } from './load-dishes.mjs';
import { buildBlogDzenItem, blogRfc822, loadBlogPosts } from './blog-lib.mjs';
import { validatePack } from './tg-critic.mjs';
import {
  DZEN_FEED_PATH,
  DZEN_FEED_URL,
  buildDzenFeed,
  buildDzenItem,
  dateKeysBack,
  dzenNote,
  rfc822Moscow,
} from './dzen-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function hasFullRecipe(dish) {
  return Array.isArray(dish.ingredients) && dish.ingredients.length > 0 && Array.isArray(dish.steps) && dish.steps.length > 0;
}

function pickDishOfDay(pool, dateKey) {
  const dayNum = Math.floor(Date.parse(dateKey + 'T00:00:00Z') / 86400000);
  const sorted = [...pool].sort((a, b) => a.id.localeCompare(b.id));
  return { dayNum, dishOfDay: sorted[dayNum % sorted.length] };
}

const argv = process.argv.slice(2);
const getFlag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const dateKey = getFlag('--date') || new Date().toLocaleDateString('sv', { timeZone: 'Europe/Moscow' });
const itemsCount = Math.max(1, Number(getFlag('--items') || process.env.DZEN_FEED_ITEMS || 10));
const blogLimit = Math.max(1, Number(getFlag('--blog-items') || process.env.DZEN_BLOG_ITEMS || 20));
const modeRaw = (getFlag('--mode') || process.env.DZEN_PUBLISH_MODE || 'draft').toLowerCase();
const mode = modeRaw === 'publish' || modeRaw === 'live' ? 'publish' : 'draft';
const dryRun = argv.includes('--dry-run');

const { DISHES, CATEGORY_META } = await loadDishes();
if (!DISHES?.length) {
  console.error('База блюд пуста - проверь src/data/dishes.ts');
  process.exit(2);
}

// Фильтруем PRO-рецепты, у которых в публичном репозитории очищены ингредиенты/шаги
const completeDishes = DISHES.filter(hasFullRecipe);
if (!completeDishes.length) {
  console.error('Нет ни одного рецепта с заполненными ингредиентами и шагами');
  process.exit(2);
}
const skippedCount = DISHES.length - completeDishes.length;

const dates = dateKeysBack(dateKey, itemsCount);
const seenDish = new Set();
const feedEntries = [];
const notes = [];

for (const dk of dates) {
  const { dishOfDay } = pickDishOfDay(completeDishes, dk);
  if (seenDish.has(dishOfDay.id)) continue;
  seenDish.add(dishOfDay.id);
  const note = dzenNote(dishOfDay, CATEGORY_META, DISHES.length);
  notes.push({ dateKey: dk, dish: dishOfDay, note });
  feedEntries.push({
    sortTs: Date.parse(rfc822Moscow(dk)),
    guid: `dish:${dishOfDay.id}`,
    xml: buildDzenItem({
      dish: dishOfDay,
      cat: CATEGORY_META,
      count: DISHES.length,
      dateKey: dk,
      mode,
    }),
  });
}

// Добавляем опубликованные статьи блога (status: approved|published и date <= dateKey)
const blogPosts = loadBlogPosts({ root: ROOT, includeDrafts: false, asOfDate: dateKey }).slice(0, blogLimit);
for (const post of blogPosts) {
  feedEntries.push({
    sortTs: Date.parse(blogRfc822(post.date)),
    guid: `blog:${post.slug}`,
    xml: buildBlogDzenItem(post, { mode }),
  });
}

// Сортируем все материалы по дате публикации (свежие сверху)
feedEntries.sort((a, b) => b.sortTs - a.sortTs);

// Критик по «сегодняшнему» рецепту дня
const today = notes[0];
const criticIssues = validatePack({
  dzen: today.note,
  dishOfDay: today.dish,
  dishes: DISHES,
});

if (criticIssues.length) {
  console.error(`КРИТИК Дзен: FAIL - ${criticIssues.length} проблем:`);
  for (const s of criticIssues) console.error(' - ' + s);
  process.exit(3);
}

const xml = buildDzenFeed(
  feedEntries.map((e) => e.xml).join('\n'),
  {
    title: 'СканРецепт - статьи и рецепты дня',
    description: 'Полезные статьи о готовке, разборы продуктов и ежедневные пошаговые рецепты СканРецепт',
  },
);
const outPath = resolve(ROOT, DZEN_FEED_PATH);

if (!dryRun) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, xml, 'utf8');
}

console.log('КРИТИК Дзен: PASS');
console.log(`Режим: ${mode} (${mode === 'draft' ? 'native-draft в Студии' : 'публикация на канал'})`);
console.log(`Якорь даты: ${dateKey}`);
console.log(`Рецептов в пуле (полных): ${completeDishes.length} (отфильтровано пустых/PRO: ${skippedCount})`);
console.log(`В ленте: ${feedEntries.length} материалов (статей блога: ${blogPosts.length}, рецептов: ${notes.length})`);
console.log(`Рецепт дня: ${today.dish.nameRu} (${today.dish.id})`);
console.log(`Лента: ${dryRun ? '(dry-run, файл не записан)' : DZEN_FEED_PATH}`);
console.log(`Публичный URL после деплоя зеркала: ${DZEN_FEED_URL}`);

if (dryRun) {
  console.log(`--- RSS head ---\n${xml.slice(0, 500)}...\n`);
}

if (!dryRun && existsSync(outPath)) {
  const bytes = readFileSync(outPath).length;
  console.log(`Размер ${DZEN_FEED_PATH}: ${bytes} байт`);
}
