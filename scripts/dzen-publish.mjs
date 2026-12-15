#!/usr/bin/env node
/**
 * Публикация рецептов дня в Яндекс Дзен через официальную RSS-ленту.
 *
 * Публичного publisher API / токена Дзена нет. Рабочий путь:
 *   draft (tg-content dzenNote) → public/dzen-feed.xml → Студия «Свой сайт» + RSS
 * Альтернатива без RSS: кросспостинг @scanrecipe → Дзен через @zen_sync_bot
 * (см. docs/dzen-auto-publish.md).
 *
 * Использование:
 *   node scripts/dzen-publish.mjs                     # лента на сегодня, mode=draft
 *   node scripts/dzen-publish.mjs --date 2026-12-15
 *   node scripts/dzen-publish.mjs --items 10          # окно дат (для первой заявки Дзен просит ≥10)
 *   node scripts/dzen-publish.mjs --mode publish      # без native-draft (сразу на канал)
 *   node scripts/dzen-publish.mjs --dry-run           # только stdout/сводка, файл не писать
 *
 * Режим: --mode draft|publish или env DZEN_PUBLISH_MODE.
 * Стиль: без длинного тире (—); критик как у TG.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { validatePack } from './tg-critic.mjs';
import {
  DZEN_FEED_PATH,
  DZEN_FEED_URL,
  buildDzenFeed,
  buildDzenItem,
  dateKeysBack,
  dzenNote,
} from './dzen-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function loadDishes() {
  const tmp = '/tmp/dzen-dishes.mjs';
  execFileSync(
    resolve(ROOT, 'node_modules/.bin/esbuild'),
    ['src/data/dishes.ts', '--bundle', '--format=esm', `--outfile=${tmp}`],
    { cwd: ROOT, stdio: 'pipe' },
  );
  const mod = await import(pathToFileURL(tmp).href);
  return { DISHES: mod.DISHES, CATEGORY_META: mod.CATEGORY_META };
}

function pickDishOfDay(DISHES, dateKey) {
  const dayNum = Math.floor(Date.parse(dateKey + 'T00:00:00Z') / 86400000);
  const sorted = [...DISHES].sort((a, b) => a.id.localeCompare(b.id));
  return { dayNum, dishOfDay: sorted[dayNum % sorted.length] };
}

const argv = process.argv.slice(2);
const getFlag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const dateKey = getFlag('--date') || new Date().toLocaleDateString('sv', { timeZone: 'Europe/Moscow' });
const itemsCount = Math.max(1, Number(getFlag('--items') || process.env.DZEN_FEED_ITEMS || 10));
const modeRaw = (getFlag('--mode') || process.env.DZEN_PUBLISH_MODE || 'draft').toLowerCase();
const mode = modeRaw === 'publish' || modeRaw === 'live' ? 'publish' : 'draft';
const dryRun = argv.includes('--dry-run');

const { DISHES, CATEGORY_META } = await loadDishes();
if (!DISHES?.length) {
  console.error('База блюд пуста - проверь src/data/dishes.ts');
  process.exit(2);
}

const dates = dateKeysBack(dateKey, itemsCount);
const seenDish = new Set();
const items = [];
const notes = [];

for (const dk of dates) {
  const { dishOfDay } = pickDishOfDay(DISHES, dk);
  // В окне дат один guid на блюдо (иначе Дзен увидит дубли link/guid).
  if (seenDish.has(dishOfDay.id)) continue;
  seenDish.add(dishOfDay.id);
  const note = dzenNote(dishOfDay, CATEGORY_META, DISHES.length);
  notes.push({ dateKey: dk, dish: dishOfDay, note });
  items.push(
    buildDzenItem({
      dish: dishOfDay,
      cat: CATEGORY_META,
      count: DISHES.length,
      dateKey: dk,
      mode,
    }),
  );
}

// Критик по «сегодняшней» заметке (якорь даты)
const today = notes[0];
const criticIssues = validatePack({
  // Только заметка Дзена: слоты TG не заполняем, чтобы не ловить лимиты опроса.
  dzen: today.note,
  dishOfDay: today.dish,
  dishes: DISHES,
});

if (criticIssues.length) {
  console.error(`КРИТИК Дзен: FAIL - ${criticIssues.length} проблем:`);
  for (const s of criticIssues) console.error(' - ' + s);
  process.exit(3);
}

const xml = buildDzenFeed(items.join('\n'));
const outPath = resolve(ROOT, DZEN_FEED_PATH);

if (!dryRun) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, xml, 'utf8');
}

console.log('КРИТИК Дзен: PASS');
console.log(`Режим: ${mode} (${mode === 'draft' ? 'native-draft в Студии' : 'публикация на канал'})`);
console.log(`Якорь даты: ${dateKey}; уникальных item: ${items.length} (окно ${itemsCount} дн.)`);
console.log(`Рецепт дня: ${today.dish.nameRu} (${today.dish.id})`);
console.log(`Лента: ${dryRun ? '(dry-run, файл не записан)' : DZEN_FEED_PATH}`);
console.log(`Публичный URL после деплоя зеркала: ${DZEN_FEED_URL}`);

if (dryRun) {
  console.log(`--- RSS head ---\n${xml.slice(0, 400)}...\n`);
}

// Подсказка: если рядом лежит старый feed, покажем, изменился ли размер
if (!dryRun && existsSync(outPath)) {
  const bytes = readFileSync(outPath).length;
  console.log(`Размер ${DZEN_FEED_PATH}: ${bytes} байт`);
}
