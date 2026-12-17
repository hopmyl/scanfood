#!/usr/bin/env node
/**
 * Генератор дневного контент-пака СканРецепт для соцсетей.
 *
 * Стиль TG (preference): без нейронных маркеров. Не использовать длинное тире
 * (—); писать обычный дефис (-), запятую или точку. Без «Итак,», канцелярита
 * и эмодзи-рядов «как у ИИ». Тон живой, человеческий. Правило дублирует
 * Project preferences; критик (tg-critic.mjs) режет длинное тире в текстах постов.
 *
 * ВАЖНО (правило после инцидента 2026-12-02): тексты описывают только то,
 * что реально есть в продукте: фото продуктов → распознавание → рецепты,
 * каталог, запасы, список покупок, фильтры, PRO (БЖУ), дневник.
 * Про «сканирование бумажных рецептов» писать НЕЛЬЗЯ - такой фичи нет.
 * Автопроверка: scripts/tg-critic.mjs (запускается автоматически, FAIL = exit 3).
 *
 * Формат канала (утверждён владельцем): вариант B «рецепт + разбор».
 * Обращение в канале - на «вы» (на сайте - «Вы»). Фото рецептов - из каталога.
 *
 * Расписание канала (МСК; cron в UTC в tg-daily.yml, MSK=UTC+3 без DST):
 *   ~10:47 - рецепт дня с фото: ингредиенты + 3 шага + ссылка (slot morning)
 *   ~14:47 - совет / разбор функции сайта с обложкой-логотипом (slot day).
 *            Текст без картинки Дзен кросспостит без обложки.
 * Ровно 2 поста в сутки. Опрос (slot evening) в паке остаётся для владельца,
 * в ежедневный cron и в --publish по умолчанию не входит.
 * CI также режет schedule-публикации вне окон слота (защита от дрейфа GHA)
 * и повтор того же слота, если пост уже есть в канале за сегодняшнюю дату МСК.
 *
 * Использование:
 *   node scripts/tg-content.mjs                        - пак на сегодня (dry-run + критик)
 *   node scripts/tg-content.mjs --date 2026-12-03      - пак на конкретную дату
 *   node scripts/tg-content.mjs --publish              - опубликовать morning+day (нужен scripts/.env)
 *   node scripts/tg-content.mjs --publish --slot morning|day|evening
 *   node scripts/tg-content.mjs --publish --force      - обойти дневное окно МСК и дубль за сутки (только вручную)
 *   node scripts/tg-content.mjs --check-published --slot morning|day
 *                                                     - только проверка дубля за сегодня (без поста)
 *
 * Дзен: блок «Для владельца - Дзен» (dzenNote) - черновик в паке.
 * Автовыкладка в Дзен - не через --publish (только TG). См. scripts/dzen-publish.mjs
 * и docs/dzen-auto-publish.md (RSS + опционально @zen_sync_bot).
 *
 * Пак: scripts/tg-drafts/<дата>.md. Выбор блюд детерминирован по дате.
 * CI: .github/workflows/tg-daily.yml (~10:47 / ~14:47 МСК).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sendText, sendPhoto, sendPoll, loadTgEnv, setChatDescription, getChat } from './tg-post.mjs';
import { validatePack, APPROVED_CTAS, SITE } from './tg-critic.mjs';
import { dzenNote, scrubAiDash, dzenTelegramHtml, dzenTelegramPlain } from './dzen-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Обложка дневного слота: тот же знак с колпаком, что на канале. JPEG для Telegram и Дзена. */
const DAY_COVER = resolve(ROOT, 'public/dzen-day-cover.jpg');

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

// ---------- 2. Советы дня - ТОЛЬКО про реальные фичи продукта ----------
// Без длинного тире (—) и прочих LLM-маркеров: см. шапку файла и tg-critic.mjs.
const TIPS = [
  'Не знаете, что приготовить на ужин? Откройте «Скан», сфотографируйте продукты из холодильника - приложение распознает их и подберёт рецепты.',
  'Список покупок собирается сам: выбрали рецепты на неделю - все ингредиенты уже в списке, осталось отметить, что дома есть.',
  'В каждой карточке рецепта указано время готовки. Фильтр «до 30 минут» выручает в будни, когда времени мало.',
  'Готовите на компанию? Ингредиенты рецепта пересчитываются на нужное число порций одним нажатием.',
  'Считаете калории? В каталоге есть фильтры «до 300», «300-500» и «500-700 ккал» - меню под вашу цель.',
  'Нажмите сердечко в карточке блюда - рецепт попадёт в «Избранное» и будет под рукой, когда решите его готовить.',
  'Раздел «Кладовая»: отметьте продукты, которые есть дома, и получите подборку рецептов именно из них.',
  'Дневник калорий показывает, какие блюда вы готовили: удобно планировать меню на неделю и не повторяться.',
  'В каталоге {count} рецептов по категориям: супы, курица, мясо, рыба, выпечка и другие.',
  'PRO открывает БЖУ по каждому рецепту: белки, жиры и углеводы на порцию.',
  'Сложность указана в каждой карточке: «лёгкая», «средняя» или «высокая». Новичкам удобнее начинать с лёгких.',
  'После регистрации неделя PRO бесплатно: БЖУ, пересчёт порций и расширенные лимиты скана.',
  'Рецепты со всего мира: итальянская паста, азиатское карри и другие. Фильтр по кухне поможет выбрать направление.',
  'Фото продуктов → идеи ужина: так работает Сканер. Часто это быстрее, чем листать каталог.',
  'Скан чека: сфотографируйте бумажный чек из магазина - продукты попадут в Кладовую (в PRO).',
  'Режим готовки: крупный шрифт, экран не гаснет. Откройте рецепт и нажмите «Готовить на кухне».',
  'Срок годности в Кладовой: укажите дату на продукте - подскажем, что приготовить раньше.',
  'Кнопка «Приготовлено» вычитает продукты из Кладовой, запасы остаются актуальными.',
  'Штрих-код на упаковке можно сканировать без лимита, даже на тарифе Лайт.',
  'Подборки «без глютена», «без лактозы», «высокобелковое», «ужин до 300 ₽» есть в фильтрах каталога.',
  'PRO: 399 ₽ в месяц (≈13 ₽ в день) - ИИ-скан продуктов, БЖУ и авторские рецепты. Год: 3 490 ₽.',
  'Семья: 1 490 ₽ в месяц - до 5 устройств, общая Кладовая и 25 сканов в неделю на аккаунт.',
  'В каталоге усилили супы и домашние завтраки. Загляните в фильтр «Супы» и «Завтраки».',
  'Готовимся к запуску: пишите в комментариях, какой рецепт разобрать следующим. Разберём в канале.',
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

// ---------- 4. Тексты постов (формат B) ----------
function formatIngredient(i) {
  const q = i.qty != null ? ` - ${i.qty}${i.unit ? ' ' + i.unit : ''}` : i.note ? ` - ${i.note}` : '';
  return `• ${esc(scrubAiDash(i.name))}${esc(scrubAiDash(q))}`;
}

function tgCaption(dish, cat, cta) {
  const meta = cat[dish.category] || {};
  const ings = (dish.ingredients || []).slice(0, 5).map(formatIngredient);
  const steps = (dish.steps || []).slice(0, 3).map((s, n) => `${n + 1}. ${esc(scrubAiDash(s))}`);
  const lines = [
    `<b>${esc(scrubAiDash(dish.nameRu))}</b> ${meta.emoji || '🍽'}`,
    `${meta.labelRu || dish.category} • ⏱ ${dish.timeMin ? dish.timeMin + ' мин' : 'время на сайте'} • 🔥 ${dish.kcal} ккал • сложность: ${DIFF_LABEL[dish.difficulty] || 'средняя'}`,
    '',
  ];
  if (ings.length) {
    lines.push('Что нужно:', ...ings, '');
  }
  if (steps.length) {
    lines.push('Как готовить:', ...steps, '');
  }
  const dzenLine = dzenTelegramHtml('recipe');
  lines.push(
    'Полный рецепт с шагами и фото:',
    `<a href="${SITE}/dish/${dish.id}">${SITE}/dish/${dish.id}</a>`,
    '',
    cta,
    '',
    dzenLine,
  );
  let text = lines.join('\n');
  // Лимит подписи Telegram - 1024. Если длиннее: убираем ингредиенты, оставляем шаги и строку Дзена.
  if (text.length > 1024 && ings.length) {
    text = [
      `<b>${esc(scrubAiDash(dish.nameRu))}</b> ${meta.emoji || '🍽'}`,
      `${meta.labelRu || dish.category} • ⏱ ${dish.timeMin ? dish.timeMin + ' мин' : 'время на сайте'} • 🔥 ${dish.kcal} ккал • сложность: ${DIFF_LABEL[dish.difficulty] || 'средняя'}`,
      '',
      ...(steps.length ? ['Как готовить:', ...steps, ''] : []),
      'Полный рецепт с шагами и фото:',
      `<a href="${SITE}/dish/${dish.id}">${SITE}/dish/${dish.id}</a>`,
      '',
      cta,
      '',
      dzenLine,
    ].join('\n');
  }
  if (text.length > 1024) {
    const budget = 1024 - dzenLine.length - 1;
    text = `${text.slice(0, Math.max(0, budget)).trimEnd()}\n${dzenLine}`;
  }
  return text;
}

/** Чередование: функция сайта / совет / сценарий. */
function tipKind(dayNum) {
  const kinds = ['feature', 'tip', 'feature', 'tip', 'feature', 'howto', 'howto'];
  return kinds[dayNum % 7];
}

function tipText(tipRaw, dayNum) {
  const kind = tipKind(dayNum);
  const title =
    kind === 'feature' ? '🔍 <b>Разбор функции</b>' : kind === 'howto' ? '🧭 <b>Как пользоваться</b>' : '💡 <b>Совет дня</b>';
  return [
    title,
    '',
    esc(tipRaw),
    '',
    `Попробуйте на <a href="${SITE}">scanrecipe.ru</a>`,
    '',
    dzenTelegramHtml('other'),
  ].join('\n');
}

function pollText(dishOfDay) {
  const q = `Какой рецепт разобрать завтра? Голосуйте 👇 (сегодня: «${scrubAiDash(dishOfDay.nameRu)}»)`;
  const line = dzenTelegramPlain('other');
  const combined = `${q}\n${line}`;
  if (combined.length <= 255) return combined;
  const short = `Какой рецепт разобрать завтра?\n${line}`;
  return short.length <= 255 ? short : line.slice(0, 255);
}

function vkPost(dish, cat) {
  const meta = cat[dish.category] || {};
  return [
    `${meta.emoji || '🍽'} ${scrubAiDash(dish.nameRu)} - рецепт дня в СканРецепт!`,
    '',
    `Время: ~${dish.timeMin || '?'} мин • ${dish.kcal} ккал на порцию • сложность: ${DIFF_LABEL[dish.difficulty] || 'средняя'}`,
    '',
    `Полный рецепт: scanrecipe.ru/dish/${dish.id}`,
    '',
    `А если не знаете, что приготовить из продуктов в холодильнике, сфотографируйте их на scanrecipe.ru, и сервис подберёт рецепты.`,
    '',
    `#сканрецепт #рецепты #готовимдома #вкусноибыстро`,
  ].join('\n');
}

function instaPost(dish, cat) {
  const meta = cat[dish.category] || {};
  return [
    `${meta.emoji || '🍽'} ${scrubAiDash(dish.nameRu).toUpperCase()}`,
    '',
    `Простой рецепт на каждый день:`,
    `⏱ ${dish.timeMin ? dish.timeMin + ' минут' : 'быстро'} • 🔥 ${dish.kcal} ккал • ${DIFF_LABEL[dish.difficulty] || 'средняя'} сложность`,
    '',
    `Полный рецепт пошагово - по ссылке в шапке профиля. А если не знаете, что приготовить из того, что в холодильнике, сфотографируйте продукты, и мы подскажем рецепты 📲`,
    '',
    `Сохраняйте, чтобы не потерять!`,
    '',
    `#рецепты #готовимдома #чтоприготовить #рецептдня #вкусно #домашняяеда #сканрецепт #foodblog`,
  ].join('\n');
}

// ---------- 5. Сборка пака ----------
function buildPack(dateKey, { dayNum, dishOfDay, poll }, cat, count) {
  const tipRaw = TIPS[dayNum % TIPS.length].replace('{count}', String(count));
  const cta = APPROVED_CTAS[dayNum % APPROVED_CTAS.length];
  const cap = tgCaption(dishOfDay, cat, cta);
  const tgMorning = { kind: 'photo', image: resolve(ROOT, 'public' + dishOfDay.image), text: cap };
  const tgDay = { kind: 'photo', image: DAY_COVER, text: tipText(tipRaw, dayNum) };
  const tgEvening = {
    kind: 'poll',
    question: pollText(dishOfDay),
    options: poll.map((d) => `${scrubAiDash(d.nameRu)} (${d.timeMin ? d.timeMin + ' мин' : '? мин'})`),
    dishIds: poll.map((d) => d.id),
  };
  const vk = vkPost(dishOfDay, cat);
  const dzen = dzenNote(dishOfDay, cat, count);
  const insta = instaPost(dishOfDay, cat);

  const md = [
    `# Контент-пак СканРецепт - ${dateKey}`,
    '',
    `Рецепт дня: **${scrubAiDash(dishOfDay.nameRu)}** (id \`${dishOfDay.id}\`, фото \`public${dishOfDay.image}\`).`,
    `Опрос (не в ежедневном cron, канал: 2 поста) - черновик для владельца. Варианты: ${poll.map((d) => scrubAiDash(d.nameRu)).join('; ')}.`,
    '',
    '## Телеграм - пост 1, ~10:47 МСК: рецепт дня с фото (формат B)',
    '',
    '```html',
    cap,
    '```',
    '',
    `Публикация: \`node scripts/tg-content.mjs --publish --slot morning\``,
    '',
    '## Телеграм - пост 2, ~14:47 МСК: совет / разбор функции',
    '',
    '```html',
    tgDay.text,
    '```',
    '',
    `Обложка: \`public/dzen-day-cover.jpg\` (логотип с колпаком). Без картинки Дзен оставляет пустую карточку.`,
    '',
    `Публикация: \`node scripts/tg-content.mjs --publish --slot day\``,
    '',
    '## Телеграм - опрос (не публикуется по расписанию; только вручную --slot evening)',
    '',
    `Вопрос: **${tgEvening.question}**`,
    '',
    ...tgEvening.options.map((o, i) => `${i + 1}. ${o}`),
    '',
    `Публикация: \`node scripts/tg-content.mjs --publish --slot evening\``,
    '',
    '---',
    '',
    '## Для владельца - ВКонтакте (копипаст)',
    '',
    vk,
    '',
    '## Для владельца - Дзен (заметка)',
    '',
    dzen,
    '',
    '## Для владельца - Инстаграм (каption к фото блюда)',
    '',
    insta,
    '',
    '_Фото для поста: публичная страница блюда или файл выше._',
    '',
    '---',
    '',
  ].join('\n');

  return { md, tgMorning, tgDay, tgEvening, vk, dzen, insta, dishOfDay };
}

// ---------- 6. Окно публикации (МСК) ----------
/** @type {Record<string, { lo: number, hi: number, label: string }>} */
const SLOT_WINDOWS_MSK = {
  morning: { lo: 9 * 60 + 30, hi: 12 * 60 + 30, label: '09:30-12:30' },
  day: { lo: 13 * 60 + 15, hi: 16 * 60 + 30, label: '13:15-16:30' },
  evening: { lo: 17 * 60 + 30, hi: 20 * 60 + 45, label: '17:30-20:45' },
};

const DAILY_SLOTS = ['morning', 'day'];

function mskMinutesNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Moscow',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return { min: h * 60 + m, hm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
}

function assertSlotWindow(slot, { force = false } = {}) {
  if (force) return;
  const win = SLOT_WINDOWS_MSK[slot];
  if (!win) return;
  const { min, hm } = mskMinutesNow();
  if (min < win.lo || min > win.hi) {
    console.error(
      `[${slot}] отказ публикации: сейчас ${hm} МСК вне окна ${win.label} (дрейф GHA / неверный запуск). Флаг --force только вручную.`,
    );
    process.exit(0);
  }
}

function mskDateKey(iso) {
  return new Date(iso).toLocaleDateString('sv', { timeZone: 'Europe/Moscow' });
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Разбор публичной ленты t.me/s/<канал>: дата + текст/фото без Bot API history. */
function parseChannelPreview(html) {
  const posts = [];
  for (const chunk of String(html).split('data-post="').slice(1)) {
    const dt = chunk.match(/datetime="([^"]+)"/);
    if (!dt) continue;
    const textMatch = chunk.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
    const text = stripHtml(textMatch ? textMatch[1] : '');
    const hrefs = [...chunk.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
    posts.push({
      iso: dt[1],
      dateKey: mskDateKey(dt[1]),
      text,
      hrefs,
      hasPhoto: chunk.includes('tgme_widget_message_photo'),
      hasPoll: chunk.includes('tgme_widget_message_poll'),
    });
  }
  return posts;
}

function slotAlreadyOnChannel(slot, posts, dateKey, dishId) {
  const today = posts.filter((p) => p.dateKey === dateKey);
  if (slot === 'morning') {
    return today.some((p) => {
      const blob = `${p.text} ${p.hrefs.join(' ')}`;
      if (dishId && blob.includes(`/dish/${dishId}`)) return true;
      return p.hasPhoto && /scanrecipe\.ru\/dish\//.test(blob);
    });
  }
  if (slot === 'day') {
    return today.some((p) => {
      if (p.hasPoll) return false;
      // Раньше дневной слот уходил текстом. Новые посты идут с обложкой-логотипом.
      return /Совет дня|Разбор функции|Как пользоваться/.test(p.text) || /Попробуйте на/.test(p.text);
    });
  }
  return false;
}

async function fetchChannelPreviewHtml(channel) {
  const name = String(channel || '@scanrecipe').replace(/^@/, '').replace(/^https?:\/\/t\.me\/(s\/)?/, '');
  const url = `https://t.me/s/${name}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'scanrecipe-tg-daily-guard' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`t.me preview HTTP ${res.status}`);
  return res.text();
}

async function slotPublishedToday(slot, { dateKey, dishId } = {}) {
  if (slot !== 'morning' && slot !== 'day') return false;
  const channel = loadTgEnv().TG_CHANNEL || '@scanrecipe';
  const html = await fetchChannelPreviewHtml(channel);
  const posts = parseChannelPreview(html);
  return slotAlreadyOnChannel(slot, posts, dateKey, dishId);
}

async function assertSlotNotPublishedToday(slot, { force = false, dateKey, dishId } = {}) {
  if (force) return false;
  if (slot !== 'morning' && slot !== 'day') return false;
  try {
    if (await slotPublishedToday(slot, { dateKey, dishId })) {
      console.log(
        `[${slot}] пропуск: за ${dateKey} МСК в канале уже есть пост этого слота. Поздний cron не дублирует.`,
      );
      return true;
    }
  } catch (e) {
    // Не блокируем единственный пост дня из-за сбоя превью; окно МСК всё равно действует.
    console.warn(`[${slot}] не удалось проверить дубль в канале: ${e.message}`);
  }
  return false;
}

// ---------- 7. Публикация в ТГ ----------
async function publish(slots, posts, { force = false, dateKey } = {}) {
  const plan = { morning: posts.tgMorning, day: posts.tgDay, evening: posts.tgEvening };
  for (const slot of slots) {
    const p = plan[slot];
    if (!p) continue;
    assertSlotWindow(slot, { force });
    if (await assertSlotNotPublishedToday(slot, { force, dateKey, dishId: posts.dishOfDay?.id })) {
      continue;
    }
    if (p.kind === 'photo') {
      if (!p.image || !existsSync(p.image)) {
        console.error(`[${slot}] нет файла обложки: ${p.image || '(пусто)'}`);
        process.exit(2);
      }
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
const checkPublished = argv.includes('--check-published');
const forcePublish = argv.includes('--force');
const slotArg = getFlag('--slot');
const nowDishes = (getFlag('--now-dishes') || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const setDescription = argv.includes('--set-description');
// По умолчанию два слота дня: рецепт + совет
const slots = slotArg ? [slotArg] : DAILY_SLOTS;

const { DISHES, CATEGORY_META } = await loadDishes();
if (!DISHES?.length) {
  console.error('База блюд пуста - проверь src/data/dishes.ts');
  process.exit(2);
}
const picks = pickDishes(DISHES, dateKey);
const pack = buildPack(dateKey, picks, CATEGORY_META, DISHES.length);

// ---------- Критик: фактчек перед записью/публикацией ----------
const issues = validatePack({
  morning: pack.tgMorning,
  day: pack.tgDay,
  evening: pack.tgEvening,
  vk: pack.vk,
  dzen: pack.dzen,
  insta: pack.insta,
  dishOfDay: pack.dishOfDay,
  dishes: DISHES,
});

let md = pack.md;
if (issues.length) {
  md += `## Отчёт критика: FAIL (${issues.length})\n\n${issues.map((s) => `- ❌ ${s}`).join('\n')}\n`;
} else {
  md += `## Отчёт критика: PASS\n\nПроверено: запрещённые темы, выдуманные факты, совпадение времени/ккал с базой, ссылки, лимиты ТГ, CTA-whitelist, дубли блюд, без длинного тире/LLM-маркеров.\n`;
}
md += `_Сгенерировано ${new Date().toISOString()}._\n`;

const draftsDir = resolve(ROOT, 'scripts/tg-drafts');
mkdirSync(draftsDir, { recursive: true });
const packPath = resolve(draftsDir, `${dateKey}.md`);
writeFileSync(packPath, md, 'utf8');

if (issues.length) {
  console.error(`КРИТИК: FAIL - ${issues.length} проблем:`);
  for (const s of issues) console.error(' - ' + s);
  console.error(`Пак записан с ошибками: scripts/tg-drafts/${dateKey}.md. Публикация ЗАПРЕЩЕНА.`);
  process.exit(3);
}

console.log(`КРИТИК: PASS`);
console.log(`Пак записан: scripts/tg-drafts/${dateKey}.md`);
console.log(`Рецепт дня: ${picks.dishOfDay.nameRu} (${picks.dishOfDay.id})`);

const CHANNEL_DESCRIPTION =
  'Из того, что есть - в то, что вкусно! https://scanrecipe.ru/ Дзен: https://dzen.ru/scanrecipe.ru';

async function channelDishIds() {
  const res = await fetch('https://t.me/s/scanrecipe', {
    headers: { 'User-Agent': 'scanrecipe-tg-now' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`t.me preview HTTP ${res.status}`);
  const html = await res.text();
  return new Set([...html.matchAll(/scanrecipe\.ru\/dish\/([a-z0-9-]+)/gi)].map((m) => m[1]));
}

async function publishNowDishes(ids) {
  const already = await channelDishIds();
  if (already.has('grilled-chicken-broccoli')) {
    console.log('Канал уже содержит grilled-chicken-broccoli, этот рецепт не повторяем.');
  }
  let n = 0;
  for (const id of ids) {
    if (id === 'grilled-chicken-broccoli' || already.has(id)) {
      console.log(`[now] пропуск ${id}: уже есть в канале`);
      continue;
    }
    const dish = DISHES.find((d) => d.id === id);
    if (!dish) {
      console.error(`[now] нет блюда ${id}`);
      process.exit(2);
    }
    const cta = APPROVED_CTAS[n % APPROVED_CTAS.length];
    const caption = tgCaption(dish, CATEGORY_META, cta);
    if (caption.includes('\u2014') || !caption.includes('https://dzen.ru/scanrecipe.ru')) {
      console.error(`[now] подпись ${id} не прошла проверку Дзена/тире`);
      process.exit(3);
    }
    if (caption.length > 1024) {
      console.error(`[now] подпись ${id} длиннее 1024`);
      process.exit(3);
    }
    const image = resolve(ROOT, 'public' + dish.image);
    const r = await sendPhoto(image, caption);
    const when = new Date((r.date || 0) * 1000).toISOString();
    console.log(`[now] ${id} опубликован, message_id=${r.message_id}, date=${when}`);
    n++;
  }
  if (!n) {
    console.error('[now] ни одного нового поста');
    process.exit(2);
  }
}

async function updateChannelDescription() {
  try {
    const chat = await getChat();
    console.log(`[desc] текущее описание: ${chat.description || '(пусто)'}`);
    await setChatDescription(CHANNEL_DESCRIPTION);
    const again = await getChat();
    console.log(`[desc] новое описание: ${again.description || '(пусто)'}`);
  } catch (e) {
    console.error(`[desc] не удалось сменить описание: ${e.message}`);
    console.error(`[desc] вставьте вручную: ${CHANNEL_DESCRIPTION}`);
  }
}

if (checkPublished) {
  const checkSlots = slotArg ? [slotArg] : DAILY_SLOTS;
  for (const slot of checkSlots) {
    try {
      const hit = await slotPublishedToday(slot, { dateKey, dishId: picks.dishOfDay.id });
      console.log(`[${slot}] за ${dateKey} МСК уже в канале: ${hit ? 'да' : 'нет'}`);
    } catch (e) {
      console.error(`[${slot}] проверка канала не удалась: ${e.message}`);
      process.exit(2);
    }
  }
} else if (doPublish && nowDishes.length) {
  await publishNowDishes(nowDishes);
  if (setDescription) await updateChannelDescription();
} else if (doPublish && setDescription && !slotArg) {
  await updateChannelDescription();
} else if (doPublish) {
  await publish(slots, pack, { force: forcePublish, dateKey });
  if (setDescription) await updateChannelDescription();
} else {
  console.log('Публикация не выполнялась (dry-run). Для публикации: --publish');
  if (nowDishes.length) {
    for (const id of nowDishes) {
      const dish = DISHES.find((d) => d.id === id);
      if (!dish) {
        console.error(`нет блюда ${id}`);
        process.exit(2);
      }
      const caption = tgCaption(dish, CATEGORY_META, APPROVED_CTAS[0]);
      console.log(`--- ${id} (${caption.length}) ---`);
      console.log(caption);
    }
  }
}
