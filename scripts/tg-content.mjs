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
 *   ~14:47 - совет / разбор функции сайта (slot day)
 *   ~18:47 - опрос: какой рецепт разобрать завтра (slot evening)
 * CI также режет schedule-публикации вне окон слота (защита от дрейфа GHA).
 *
 * Использование:
 *   node scripts/tg-content.mjs                        - пак на сегодня (dry-run + критик)
 *   node scripts/tg-content.mjs --date 2026-12-03      - пак на конкретную дату
 *   node scripts/tg-content.mjs --publish              - опубликовать morning+day+evening (нужен scripts/.env)
 *   node scripts/tg-content.mjs --publish --slot morning|day|evening
 *   node scripts/tg-content.mjs --publish --force      - обойти дневное окно МСК (только вручную)
 *
 * Пак: scripts/tg-drafts/<дата>.md. Выбор блюд детерминирован по дате.
 * CI: .github/workflows/tg-daily.yml (~10:47 / ~14:47 / ~18:47 МСК).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sendText, sendPhoto, sendPoll } from './tg-post.mjs';
import { validatePack, APPROVED_CTAS, SITE } from './tg-critic.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
/** Убрать LLM-тире из кусков блюда (шаги/заметки), попадающих в TG-подпись. */
function scrubAiDash(s = '') {
  return String(s).replace(/\u2014/g, '-').replace(/\u2013/g, '-');
}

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
  lines.push(
    'Полный рецепт с шагами и фото:',
    `<a href="${SITE}/dish/${dish.id}">${SITE}/dish/${dish.id}</a>`,
    '',
    cta,
  );
  let text = lines.join('\n');
  // Лимит подписи Telegram - 1024. Если длиннее: убираем ингредиенты, оставляем шаги.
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
    ].join('\n');
  }
  return text.slice(0, 1024);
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
  ].join('\n');
}

function pollText(dishOfDay) {
  return `Какой рецепт разобрать завтра? Голосуйте 👇 (сегодня: «${scrubAiDash(dishOfDay.nameRu)}»)`;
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

function dzenNote(dish, cat, count) {
  const meta = cat[dish.category] || {};
  const ings = dish.ingredients
    .map((i) => {
      const q = i.qty != null ? ` - ${i.qty}${i.unit ? ' ' + i.unit : ''}` : i.note ? ` - ${i.note}` : '';
      return `- ${scrubAiDash(i.name)}${scrubAiDash(q)}`;
    })
    .join('\n');
  const steps = dish.steps.map((s, n) => `${n + 1}. ${scrubAiDash(s)}`).join('\n');
  return [
    `${scrubAiDash(dish.nameRu)}: простой рецепт на каждый день`,
    '',
    `${meta.emoji || '🍽'} ${meta.labelRu || ''} • ${dish.timeMin ? '~' + dish.timeMin + ' минут' : ''} • ${dish.kcal} ккал на порцию. Как приготовить ${scrubAiDash(dish.nameRu).toLowerCase()} дома: список ингредиентов и пошаговый рецепт.`,
    '',
    'Ингредиенты (на 1 порцию):',
    ings,
    '',
    'Приготовление:',
    steps,
    '',
    `Этот рецепт и ещё ${count - 1} других в каталоге СканРецепт (scanrecipe.ru/dish/${dish.id}). Сервис не только показывает рецепты, но и подбирает их под ваши продукты: сфотографируйте содержимое холодильника - распознаем ингредиенты и предложим, что приготовить. Ингредиенты пересчитываются на нужное число порций, список покупок собирается автоматически.`,
    '',
    'Подписывайтесь на канал, чтобы не пропустить рецепты дня.',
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
  const tgDay = { kind: 'text', text: tipText(tipRaw, dayNum) };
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
    `Опрос вечера - подписчики голосуют, какой рецепт разобрать в завтрашнем посте. Варианты: ${poll.map((d) => scrubAiDash(d.nameRu)).join('; ')}.`,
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
    `Публикация: \`node scripts/tg-content.mjs --publish --slot day\``,
    '',
    '## Телеграм - пост 3, ~18:47 МСК: опрос на завтра',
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

// ---------- 7. Публикация в ТГ ----------
async function publish(slots, posts, { force = false } = {}) {
  const plan = { morning: posts.tgMorning, day: posts.tgDay, evening: posts.tgEvening };
  for (const slot of slots) {
    const p = plan[slot];
    if (!p) continue;
    assertSlotWindow(slot, { force });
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
const forcePublish = argv.includes('--force');
const slotArg = getFlag('--slot');
// По умолчанию все три слота дня
const slots = slotArg ? [slotArg] : ['morning', 'day', 'evening'];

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

if (doPublish) {
  await publish(slots, pack, { force: forcePublish });
} else {
  console.log('Публикация не выполнялась (dry-run). Для публикации: --publish');
}
