#!/usr/bin/env node
/**
 * Генератор дневного контент-пака СканРецепт для соцсетей.
 *
 * Собирает из базы блюд (только опубликованные, с фото) готовые тексты:
 *   — Телеграм: 3 поста (рецепт дня с фото, совет дня, вечерний опрос);
 *   — ВКонтакте, Дзен, Инстаграм: заготовки для владельца (копипаст).
 *
 * Использование:
 *   node scripts/tg-content.mjs                        — сгенерировать пак на сегодня
 *   node scripts/tg-content.mjs --date 2026-12-03      — пак на конкретную дату
 *   node scripts/tg-content.mjs --publish              — опубликовать ТГ-посты (нужен scripts/.env)
 *   node scripts/tg-content.mjs --publish --slot morning|day|evening
 *
 * Пак пишется в scripts/tg-drafts/<дата>.md. Выбор блюд детерминирован по дате:
 * один и тот же день всегда даёт один и тот же пак (можно перегенерировать).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sendText, sendPhoto, sendPoll } from './tg-post.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://scanrecipe.ru';

// ---------- 1. Загрузка базы блюд (esbuild-бандл TS во временный mjs) ----------
async function loadDishes() {
  const tmp = '/tmp/tg-dishes.mjs';
  execFileSync(
    resolve(ROOT, 'node_modules/.bin/esbuild'),
    ['src/data/dishes.ts', '--bundle', '--format=esm', `--outfile=${tmp}`],
    { cwd: ROOT, stdio: 'pipe' },
  );
  const mod = await import(pathToFileURL(tmp).href);
  return { DISHES: mod.DISHES, CATEGORY_META: mod.CATEGORY_META };
}

// ---------- 2. Советы дня (ротация) ----------
const TIPS = [
  'Бабушкин блокнот с рецептами живёт в одном экземпляре. Отсканируйте его в СканРецепт — и рецепты семьи всегда под рукой, даже на даче.',
  'Совет: сканируйте рецепты не по одному, а сразу пачкой. Пять минут с телефоном — и вся стопка вырезок из журналов стала аккуратной библиотекой.',
  'Продукты лежат в холодильнике, а ideas нет? Сканер подскажет, что приготовить из того, что уже есть — без похода в магазин.',
  'Записали рецепт от подруги на салфетке? Сфотографируйте его в СканРецепт — салфетка потеряется, рецепт останется.',
  'Готовите по бумажному рецепту и постоянно теряете страницу? На телефоне рецепт всегда открыт на нужном шаге, руки остаются чистыми.',
  'Список покупок собирается сам: выбрали рецепты на неделю — все ингредиенты уже в списке, осталось отметить, что дома есть.',
  'Мамина тетрадка, тетрадь по кулинарии 1985 года, вырезки — сканер распознаёт рукописные рецепты и превращает их в аккуратные карточки.',
  'Делите рецепт на порции: в карточке блюда можно пересчитать количество ингредиентов на любое число гостей.',
  'Храните рецепты по категориям: завтраки, супы, выпечка. В СканРецепт всё само разложится по полкам каталога.',
  'Планируете ужин на компанию? Смотрите время приготовления заранее — фильтр «до 30 минут» спасает в будни.',
  'Учёные говорят, что 70% семейных рецептов теряется за одно поколение. Отсканируйте семейную тетрадь — это час дел, а память — навсегда.',
  'Совет для ПП: в каждой карточке блюда есть калорийность, а в PRO — БЖУ. Отсканируйте свои рецепты и считайте без калькулятора.',
  'Перед праздниками удобно открыть избранные рецепты заранее: жмите звёздочку в карточке — рецепт сохранится в «Избранном».',
  'Рецепт на иностранном языке? Сканер распознаёт текст и переводит его в карточку — ингредиенты и шаги будут на русском.',
];

const DIFF_LABEL = { easy: 'лёгкая', medium: 'средняя', hard: 'высокая' };
const esc = (s = '') => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------- 3. Выбор блюд по дате (детерминированный) ----------
function pickDishes(DISHES, dateKey) {
  const dayNum = Math.floor(Date.parse(dateKey + 'T00:00:00Z') / 86400000);
  const sorted = [...DISHES].sort((a, b) => a.id.localeCompare(b.id));
  const dishOfDay = sorted[dayNum % sorted.length];
  const used = new Set([dishOfDay.id]);
  const poll = [];
  let k = 1;
  while (poll.length < 3 && k < sorted.length * 2) {
    const d = sorted[(dayNum * (2 + k) + k * 7 + 13) % sorted.length];
    if (!used.has(d.id)) {
      used.add(d.id);
      poll.push(d);
    }
    k++;
  }
  return { dayNum, dishOfDay, poll };
}

// ---------- 4. Тексты постов ----------
function tgCaption(dish, cat) {
  const meta = cat[dish.category] || {};
  const parts = [
    `<b>${esc(dish.nameRu)}</b> ${meta.emoji || '🍽'}`,
    `${meta.labelRu || dish.category} • ⏱ ${dish.timeMin ? dish.timeMin + ' мин' : 'время на сайте'} • 🔥 ${dish.kcal} ккал • сложность: ${DIFF_LABEL[dish.difficulty] || 'средняя'}`,
    '',
    `Полный рецепт с шагами и фото — на сайте:`,
    `<a href="${SITE}/dish/${dish.id}">${SITE}/dish/${dish.id}</a>`,
    '',
    `📲 СканРецепт — сканируйте свои бумажные рецепты: они всегда будут с вами.`,
  ];
  return parts.join('\n');
}

function tipText(tip) {
  return [
    `💡 <b>Совет дня</b>`,
    '',
    esc(tip),
    '',
    `Все рецепты — в каталоге: <a href="${SITE}">${SITE.replace('https://', '')}</a>`,
  ].join('\n');
}

function pollText(dishOfDay) {
  return `Готовим сегодня? Выберите, о каком рецепте рассказать завтра 👇 (сегодня был «${dishOfDay.nameRu}»)`;
}

function vkPost(dish, cat) {
  const meta = cat[dish.category] || {};
  return [
    `${meta.emoji || '🍽'} ${dish.nameRu} — рецепт дня в СканРецепт!`,
    '',
    `Время: ~${dish.timeMin || '?'} мин • ${dish.kcal} ккал на порцию • сложность: ${DIFF_LABEL[dish.difficulty] || 'средняя'}`,
    '',
    `Забыли, где лежит любимый рецепт из журнала? Отсканируйте его — и готовьте с телефона: ингредиенты, шаги, таймеры. Больше рецептов: scanrecipe.ru/dish/${dish.id}`,
    '',
    `#сканрецепт #рецепты #готовимдома #вкусноибыстро`,
  ].join('\n');
}

function dzenNote(dish, cat) {
  const meta = cat[dish.category] || {};
  const ings = dish.ingredients
    .map((i) => {
      const q = i.qty != null ? ` — ${i.qty}${i.unit ? ' ' + i.unit : ''}` : i.note ? ` — ${i.note}` : '';
      return `- ${i.name}${q}`;
    })
    .join('\n');
  const steps = dish.steps.map((s, n) => `${n + 1}. ${s}`).join('\n');
  return [
    `${dish.nameRu}: простой рецепт на каждый день`,
    '',
    `${meta.emoji || '🍽'} ${meta.labelRu || ''} • ${dish.timeMin ? '~' + dish.timeMin + ' минут' : ''} • ${dish.kcal} ккал на порцию. Рассказываем, как приготовить ${dish.nameRu.toLowerCase()} дома: список ингредиентов и пошаговый рецепт. А если ваши рецепты живут в бумажных тетрадях — в конце расскажем, как оцифровать их за пару минут.`,
    '',
    'Ингредиенты (на 1 порцию):',
    ings,
    '',
    'Приготовление:',
    steps,
    '',
    `Этот и ещё сотни рецептов — в каталоге СканРецепт (scanrecipe.ru/dish/${dish.id}). Сервис сканирует бумажные рецепты с фото и превращает их в удобные карточки: ингредиенты пересчитываются на нужное число порций, список покупок собирается автоматически.`,
    '',
    'Подписывайтесь на канал, чтобы не пропустить рецепты дня.',
  ].join('\n');
}

function instaPost(dish, cat) {
  const meta = cat[dish.category] || {};
  return [
    `${meta.emoji || '🍽'} ${dish.nameRu.toUpperCase()}`,
    '',
    `Простой рецепт на каждый день:`,
    `⏱ ${dish.timeMin ? dish.timeMin + ' минут' : 'быстро'} • 🔥 ${dish.kcal} ккал • ${DIFF_LABEL[dish.difficulty] || 'средняя'} сложность`,
    '',
    `Полный рецепт пошагово — по ссылке в шапке профиля. А ещё у нас умеют сканировать бумажные рецепты: бабушкина тетрадь станет аккуратной библиотекой 📲`,
    '',
    `Сохраняйте, чтобы не потерять!`,
    '',
    `#рецепты #готовимдома #чтоприготовить #рецептдня #вкусно #домашняяеда #сканрецепт #foodblog`,
  ].join('\n');
}

// ---------- 5. Сборка пака ----------
function buildPack(dateKey, { dishOfDay, poll }, cat) {
  const tip = TIPS[/* dayNum */ Math.floor(Date.parse(dateKey + 'T00:00:00Z') / 86400000) % TIPS.length];
  const cap = tgCaption(dishOfDay, cat);
  const tgMorning = { kind: 'photo', image: resolve(ROOT, 'public' + dishOfDay.image), text: cap };
  const tgDay = { kind: 'text', text: tipText(tip) };
  const tgEvening = {
    kind: 'poll',
    question: pollText(dishOfDay),
    options: poll.map((d) => `${d.nameRu} (${d.timeMin ? d.timeMin + ' мин' : '? мин'})`),
  };

  const md = [
    `# Контент-пак СканРецепт — ${dateKey}`,
    '',
    `Рецепт дня: **${dishOfDay.nameRu}** (${dishOfDay.id}), опрос: ${poll.map((d) => d.nameRu).join(', ')}.`,
    `Фото: \`public${dishOfDay.image}\``,
    '',
    '## Телеграм — пост 1, утро (~10:00 МСК): рецепт дня с фото',
    '',
    '```html',
    cap,
    '```',
    '',
    `Публикация: \`node scripts/tg-content.mjs --publish --slot morning\``,
    '',
    '## Телеграм — пост 2, день (~16:00 МСК): совет',
    '',
    '```html',
    tgDay.text,
    '```',
    '',
    `Публикация: \`node scripts/tg-content.mjs --publish --slot day\``,
    '',
    '## Телеграм — пост 3, вечер (~20:00 МСК): опрос',
    '',
    `Вопрос: **${tgEvening.question}**`,
    '',
    ...tgEvening.options.map((o, i) => `${i + 1}. ${o}`),
    '',
    `Публикация: \`node scripts/tg-content.mjs --publish --slot evening\``,
    '',
    '---',
    '',
    '## Для владельца — ВКонтакте (копипаст)',
    '',
    vkPost(dishOfDay, cat),
    '',
    '## Для владельца — Дзен (заметка)',
    '',
    dzenNote(dishOfDay, cat),
    '',
    '## Для владельца — Инстаграм (каption к фото блюда)',
    '',
    instaPost(dishOfDay, cat),
    '',
    '_Фото для поста: публичная страница блюда или файл выше._',
    '',
    '---',
    '',
  ].join('\n');

  return { md, tgMorning, tgDay, tgEvening };
}

// ---------- 6. Публикация в ТГ ----------
async function publish(slots, posts) {
  const plan = { morning: posts.tgMorning, day: posts.tgDay, evening: posts.tgEvening };
  for (const slot of slots) {
    const p = plan[slot];
    if (!p) continue;
    if (p.kind === 'photo') {
      const r = await sendPhoto(p.image, p.text);
      console.log(`[${slot}] фото опубликовано, message_id=${r.message_id}`);
    } else if (p.kind === 'text') {
      const r = await sendText(p.text);
      console.log(`[${slot}] текст опубликован, message_id=${r.message_id}`);
    } else {
      const r = await sendPoll(p.question, p.options);
      console.log(`[${slot}] опрос опубликован, message_id=${r.message_id}`);
    }
  }
}

// ---------- CLI ----------
const argv = process.argv.slice(2);
const getFlag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const dateKey = getFlag('--date') || new Date().toLocaleDateString('sv', { timeZone: 'Europe/Moscow' });
const doPublish = argv.includes('--publish');
const slotArg = getFlag('--slot');
const slots = slotArg ? [slotArg] : ['morning', 'day', 'evening'];

const { DISHES, CATEGORY_META } = await loadDishes();
if (!DISHES?.length) {
  console.error('База блюд пуста — проверь src/data/dishes.ts');
  process.exit(2);
}
const picks = pickDishes(DISHES, dateKey);
const pack = buildPack(dateKey, picks, CATEGORY_META);

const draftsDir = resolve(ROOT, 'scripts/tg-drafts');
mkdirSync(draftsDir, { recursive: true });
const packPath = resolve(draftsDir, `${dateKey}.md`);
writeFileSync(packPath, pack.md, 'utf8');
console.log(`Пак записан: scripts/tg-drafts/${dateKey}.md`);
console.log(`Рецепт дня: ${picks.dishOfDay.nameRu} (${picks.dishOfDay.id})`);

if (doPublish) {
  await publish(slots, pack);
} else {
  console.log('Публикация не выполнялась (dry-run). Для публикации: --publish');
}
