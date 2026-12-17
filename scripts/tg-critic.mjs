#!/usr/bin/env node
/**
 * Критик контент-паков СканРецепт - детерминированная проверка перед публикацией.
 *
 * Задача - не пропускать «детские ошибки» класса «контент про то, чего в продукте нет»:
 *   1. Запрещённые темы (бумажные рецепты, тетрадки - фичи НЕТ в продукте);
 *   2. Выдуманные факты: проценты, «учёные доказали», статистика;
 *   3. Расхождение фактов о блюде (время/ккал) с базой src/data/dishes.ts;
 *   4. Ссылки только на опубликованные блюда;
 *   5. Лимиты Telegram (подпись фото ≤1024, пост ≤4096, опрос ≤255/10×100);
 *   6. CTA только из утверждённого списка (whitelist);
 *   7. Дубли блюд между постами одного дня;
 *   8. LLM-маркеры в текстах (длинное тире —, «Итак,» и т.п.).
 *
 * Стиль TG (preference): без нейронных tells; — → дефис/запятая/точка; тон человеческий.
 *
 * Возвращает массив проблем: [] = PASS.
 */
export const SITE = 'https://scanrecipe.ru';
export const DZEN_CHANNEL_URL = 'https://dzen.ru/scanrecipe.ru';

/** Утверждённые владельцем CTA-фразы (строки, начинающиеся с 📲). В канале - на «вы». */
export const APPROVED_CTAS = [
  '📲 Сфотографируйте продукты из холодильника - СканРецепт подскажет, что из них приготовить.',
  '📲 СканРецепт: фото продуктов → идеи ужина за минуту.',
  '📲 Что приготовить из того, что есть? Сфотографируйте продукты - подскажем.',
];

/** Темы, которых НЕТ в продукте: упоминание = FAIL. */
const FORBIDDEN_RE =
  /(бумажн|тетрад|вырезк|салфетк|рукопис|блокнот|оцифров|сканир\w*\s+(свои\w*\s+)?рецепт|рецепт\w*\s+(со\s+)?сканир|семейн\w*\s+(рецепт|архив|память)|из\s+журнала|с журнальн)/i;

/** Выдуманная статистика и ссылки на науку без источника. */
const INVENTED_FACTS_RE = /(\d+\s*%|учёные|исследован|статистик|эксперты\s+говорят|доказано)/i;

/** Типичные LLM-маркеры в русском тексте постов (главное - длинное тире U+2014). */
const AI_TELL_DASH_RE = /\u2014/;
// Без \b: в JS без unicode-флага кириллица не считается «словом», граница ломается.
const AI_TELL_PHRASE_RE =
  /(?:^|[\n.!?]\s*)(Итак|Важно отметить|Стоит отметить|В заключение|Давайте разбер\w*|Не секрет(?:,|\s+что)|В современном мире|Погрузитесь|Откройте для себя)(?=[\s,.:;!?]|$)/iu;
/** Ряд из 4+ эмодзи подряд без текста между ними - выглядит как AI-декор. */
const AI_EMOJI_ROW_RE = /(?:\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)?\s*){4,}/u;

const esc = (s) => JSON.stringify(String(s).slice(0, 90));

export function validatePack(bundle) {
  const issues = [];
  const { morning, day, evening, vk, dzen, insta, dishOfDay, dishes } = bundle;

  const allTexts = {
    'ТГ утро (подпись фото)': morning?.text || '',
    'ТГ день (совет)': day?.text || '',
    'ТГ вечер (вопрос опроса)': evening?.question || '',
    'ТГ вечер (варианты)': (evening?.options || []).join('\n'),
    'ВК': vk || '',
    'Дзен': dzen || '',
    'Инста': insta || '',
  };

  // 1. Запрещённые темы + 2. выдуманные факты
  for (const [where, text] of Object.entries(allTexts)) {
    const f = text.match(FORBIDDEN_RE);
    if (f) issues.push(`[ЗАПРЕЩЁННАЯ ТЕМА] ${where}: упоминание «${f[0]}» - такой фичи в продукте нет. Опиши только: фото продуктов → рецепты, запасы, список покупок, каталог, фильтры, PRO/БЖУ, дневник.`);
    const p = text.match(INVENTED_FACTS_RE);
    if (p) issues.push(`[ВЫДУМАННЫЙ ФАКТ] ${where}: «${p[0]}» - проценты/наука без источника запрещены. Убирай или заменяй на проверяемый факт из карточки блюда.`);
  }

  // 1b. LLM-маркеры (длинное тире и явные tells) - в текстах, уходящих в канал/копипаст
  for (const [where, text] of Object.entries(allTexts)) {
    if (AI_TELL_DASH_RE.test(text)) {
      issues.push(`[LLM-СТИЛЬ] ${where}: длинное тире (—). Замени на обычный дефис (-), запятую или точку.`);
    }
    const phrase = text.match(AI_TELL_PHRASE_RE);
    if (phrase) {
      issues.push(`[LLM-СТИЛЬ] ${where}: канцелярский/нейро-зачин «${phrase[1]}». Перепиши живее, без шаблонных вводных.`);
    }
    if (AI_EMOJI_ROW_RE.test(text)) {
      issues.push(`[LLM-СТИЛЬ] ${where}: ряд из 4+ эмодзи подряд. Оставь 1-2 по смыслу, без декоративной гирлянды.`);
    }
  }

  // 3. Факты о блюде дня: время/ккал в подписи должны совпадать с базой
  if (morning?.text && dishOfDay) {
    const d = dishes.find((x) => x.id === dishOfDay.id);
    if (!d) {
      issues.push(`[ФАКТ] Блюдо дня ${esc(dishOfDay.id)} не найдено в DISHES - оно точно опубликовано (есть фото)?`);
    } else {
      const t = morning.text.match(/⏱\s*(\d+)\s*мин/);
      if (t && d.timeMin != null && Number(t[1]) !== d.timeMin) {
        issues.push(`[ФАКТ] Подпись ТГ-утро: время ${t[1]} мин, в базе ${d.timeMin} мин (${d.id}).`);
      }
      const k = morning.text.match(/(\d+)\s*ккал/);
      if (k && Number(k[1]) !== d.kcal) {
        issues.push(`[ФАКТ] Подпись ТГ-утро: ${k[1]} ккал, в базе ${d.kcal} ккал (${d.id}).`);
      }
      if (!morning.text.includes(d.nameRu)) {
        issues.push(`[ФАКТ] В подписи ТГ-утро нет названия блюда «${d.nameRu}».`);
      }
    }
  }

  // 4. Ссылки: разрешены только голый домен и /dish/<опубликованный id>
  const published = new Set(dishes.map((d) => d.id));
  for (const [where, text] of Object.entries(allTexts)) {
    for (const m of String(text).matchAll(/scanrecipe\.ru[^\s,.)"'<>]*/gi)) {
      const u = m[0];
      if (u === 'scanrecipe.ru') continue; // голый домен - ок
      const dm = u.match(/^scanrecipe\.ru\/dish\/([a-z0-9-]+)$/i);
      if (dm && published.has(dm[1])) continue;
      issues.push(
        `[ССЫЛКА] ${where}: ${esc(u)} - разрешены только scanrecipe.ru и scanrecipe.ru/dish/<id опубликованного блюда>.`,
      );
    }
  }

  // 5. Лимиты Telegram
  const lim = [
    ['подпись фото (ТГ утро)', morning?.text, 1024],
    ['подпись фото (ТГ день)', day?.text, 1024],
    ['вопрос опроса', evening?.question, 255],
  ];
  if (day && day.kind !== 'photo') {
    issues.push('[ДЗЕН] ТГ день: пост должен уходить с картинкой. Без обложки кросспостинг в Дзен оставляет серую карточку.');
  }
  if (day && day.kind === 'photo' && !String(day.image || '').includes('dzen-day-cover.jpg')) {
    issues.push('[ДЗЕН] ТГ день: нет обложки public/dzen-day-cover.jpg с логотипом.');
  }
  for (const [where, text, max] of lim) {
    if (text && text.length > max) issues.push(`[ЛИМИТ ТГ] ${where}: ${text.length} символов при лимите ${max}.`);
  }
  if (evening?.options) {
    if (evening.options.length < 2 || evening.options.length > 10) {
      issues.push(`[ЛИМИТ ТГ] Опрос: ${evening.options.length} вариантов, нужно 2-10.`);
    }
    for (const o of evening.options) {
      if (o.length > 100) issues.push(`[ЛИМИТ ТГ] Вариант опроса длиннее 100: ${esc(o)}`);
      if (/мин\s+мин/i.test(o)) issues.push(`[ОПЕЧАТКА] Вариант опроса с двойным «мин»: ${esc(o)}`);
    }
  }

  // 6. CTA только из whitelist
  for (const [where, text] of Object.entries(allTexts)) {
    for (const line of String(text).split('\n')) {
      if (/^\s*📲/.test(line) && !APPROVED_CTAS.some((c) => line.trim() === c)) {
        issues.push(`[CTA] ${where}: фраза не из утверждённого списка: ${esc(line)}. Разрешено: ${APPROVED_CTAS.length} шт. (см. APPROVED_CTAS в tg-critic.mjs).`);
      }
    }
  }

  // 7. Дубли блюд между постами
  const ids = [dishOfDay?.id, ...(evening?.dishIds || [])].filter(Boolean);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) issues.push(`[ДУБЛИ] Одно блюдо в двух постах дня: ${dup.join(', ')}.`);
  if (evening?.dishIds) {
    const edup = evening.dishIds.filter((x, i) => evening.dishIds.indexOf(x) !== i);
    if (edup.length) issues.push(`[ДУБЛИ] Повтор в вариантах опроса: ${edup.join(', ')}.`);
  }

  // 7b. Каждый пост канала ведёт на Дзен
  for (const [where, text] of [
    ['ТГ утро (подпись фото)', morning?.text || ''],
    ['ТГ день (совет)', day?.text || ''],
    ['ТГ вечер (вопрос опроса)', evening?.question || ''],
  ]) {
    if (text && !text.includes(DZEN_CHANNEL_URL)) {
      issues.push(`[ДЗЕН] ${where}: нет ссылки на канал ${DZEN_CHANNEL_URL}.`);
    }
  }

  // 8. Незаполненные шаблоны
  for (const [where, text] of Object.entries(allTexts)) {
    if (/\{count\}|\{[a-z]+\}|undefined|NaN/.test(String(text))) {
      issues.push(`[ШАБЛОН] ${where}: остались незаполненные плейсхолдеры.`);
    }
  }

  return issues;
}
