/**
 * Черновики и RSS для Яндекс Дзена (официальный путь без publisher API).
 *
 * Публичного API публикации в Дзен нет. Документированные каналы доставки:
 *   1) RSS 2.0 с разметкой Дзена (сайт → канал в Студии)
 *   2) кросспостинг из публичного Telegram через @zen_sync_bot
 *
 * Стиль: без длинного тире (—) и прочих нейро-маркеров (как TG).
 */
import { SITE } from './tg-critic.mjs';

export const DZEN_FEED_PATH = 'public/dzen-feed.xml';
export const DZEN_FEED_URL = `${SITE}/dzen-feed.xml`;
/** Публичный канал, который синхронизирован с @scanrecipe. */
export const DZEN_CHANNEL_URL = 'https://dzen.ru/scanrecipe.ru';

/** Короткая строка для Telegram: без длинного тире. */
export function dzenTelegramPlain(kind = 'recipe') {
  const lead = kind === 'recipe' ? 'Рецепт также на Дзене:' : 'Также на Дзене:';
  return `${lead} ${DZEN_CHANNEL_URL}`;
}

export function dzenTelegramHtml(kind = 'recipe') {
  const lead = kind === 'recipe' ? 'Рецепт также на Дзене:' : 'Также на Дзене:';
  return `${lead} <a href="${DZEN_CHANNEL_URL}">${DZEN_CHANNEL_URL}</a>`;
}

const DIFF_LABEL = { easy: 'лёгкая', medium: 'средняя', hard: 'высокая' };

/** Убрать LLM-тире из кусков блюда. */
export function scrubAiDash(s = '') {
  return String(s).replace(/\u2014/g, '-').replace(/\u2013/g, '-');
}

function xmlEsc(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Текст заметки для копипаста / пака (plain). */
export function dzenNote(dish, cat, count) {
  const meta = cat[dish.category] || {};
  const ings = (dish.ingredients || [])
    .map((i) => {
      const q = i.qty != null ? ` - ${i.qty}${i.unit ? ' ' + i.unit : ''}` : i.note ? ` - ${i.note}` : '';
      return `- ${scrubAiDash(i.name)}${scrubAiDash(q)}`;
    })
    .join('\n');
  const steps = (dish.steps || []).map((s, n) => `${n + 1}. ${scrubAiDash(s)}`).join('\n');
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
    `Этот рецепт и ещё ${count - 1} других в каталоге СканРецепт (${SITE}/dish/${dish.id}). Сервис не только показывает рецепты, но и подбирает их под ваши продукты: сфотографируйте содержимое холодильника - распознаем ингредиенты и предложим, что приготовить. Ингредиенты пересчитываются на нужное число порций, список покупок собирается автоматически.`,
    '',
    'Подписывайтесь на канал, чтобы не пропустить рецепты дня.',
  ].join('\n');
}

/** HTML для content:encoded (только теги из справки Дзена). */
export function dzenArticleHtml(dish, cat, count) {
  const meta = cat[dish.category] || {};
  const title = scrubAiDash(dish.nameRu);
  const imgUrl = `${SITE}${dish.image || ''}`;
  const ings = (dish.ingredients || [])
    .map((i) => {
      const q = i.qty != null ? ` - ${i.qty}${i.unit ? ' ' + i.unit : ''}` : i.note ? ` - ${i.note}` : '';
      return `<li>${xmlEsc(scrubAiDash(i.name) + scrubAiDash(q))}</li>`;
    })
    .join('');
  const steps = (dish.steps || [])
    .map((s) => `<li>${xmlEsc(scrubAiDash(s))}</li>`)
    .join('');
  const metaLine = [
    meta.labelRu || '',
    dish.timeMin ? `~${dish.timeMin} минут` : '',
    `${dish.kcal} ккал на порцию`,
    `сложность: ${DIFF_LABEL[dish.difficulty] || 'средняя'}`,
  ]
    .filter(Boolean)
    .join(' • ');

  return [
    `<h1>${xmlEsc(title)}: простой рецепт на каждый день</h1>`,
    `<figure><img src="${xmlEsc(imgUrl)}"/></figure>`,
    `<p>${xmlEsc(metaLine)}. Как приготовить ${xmlEsc(title.toLowerCase())} дома: список ингредиентов и пошаговый рецепт.</p>`,
    `<h2>Ингредиенты (на 1 порцию)</h2>`,
    `<ul>${ings}</ul>`,
    `<h2>Приготовление</h2>`,
    `<ol>${steps}</ol>`,
    `<p>Этот рецепт и ещё ${count - 1} других в каталоге СканРецепт (<a href="${SITE}/dish/${xmlEsc(dish.id)}">${SITE}/dish/${xmlEsc(dish.id)}</a>). Сервис подбирает рецепты под ваши продукты: сфотографируйте содержимое холодильника - распознаем ингредиенты и предложим, что приготовить. Ингредиенты пересчитываются на нужное число порций, список покупок собирается автоматически.</p>`,
    `<p>Подписывайтесь на канал, чтобы не пропустить рецепты дня.</p>`,
  ].join('');
}

/** RFC822 pubDate в Europe/Moscow. */
export function rfc822Moscow(dateKey, hour = 10, minute = 30) {
  const d = new Date(`${dateKey}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+03:00`);
  return d.toUTCString().replace('GMT', '+0000');
}

/**
 * Один item RSS Дзена.
 * @param {'draft'|'publish'} mode - draft → category native-draft; publish → сразу на канал
 */
export function buildDzenItem({ dish, cat, count, dateKey, mode = 'draft' }) {
  const title = `${scrubAiDash(dish.nameRu)}: простой рецепт на каждый день`;
  const link = `${SITE}/dish/${dish.id}`;
  const imgUrl = `${SITE}${dish.image || ''}`;
  const description = `${scrubAiDash(dish.nameRu)} - рецепт дня в СканРецепт. ${dish.timeMin ? '~' + dish.timeMin + ' мин' : ''} • ${dish.kcal} ккал.`;
  const categories = ['format-article', 'blogs_only', 'index', 'comment-all'];
  if (mode === 'draft') categories.unshift('native-draft');

  const catsXml = categories.map((c) => `    <category>${xmlEsc(c)}</category>`).join('\n');
  const html = dzenArticleHtml(dish, cat, count);

  return `  <item>
    <title>${xmlEsc(title)}</title>
    <link>${xmlEsc(link)}</link>
    <guid isPermaLink="true">${xmlEsc(link)}</guid>
    <pubDate>${rfc822Moscow(dateKey)}</pubDate>
${catsXml}
    <enclosure url="${xmlEsc(imgUrl)}" type="image/jpeg"/>
    <description>${xmlEsc(description)}</description>
    <content:encoded><![CDATA[${html}]]></content:encoded>
  </item>`;
}

/** Полная лента RSS 2.0 под разметку Дзена. */
export function buildDzenFeed(itemsXml, { title = 'СканРецепт - рецепты дня', description = 'Ежедневные рецепты и разборы СканРецепт' } = {}) {
  const now = new Date().toUTCString().replace('GMT', '+0000');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:media="http://search.yahoo.com/mrss/"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:atom="http://www.w3.org/2005/Atom"
  xmlns:georss="http://www.georss.org/georss">
  <channel>
    <title>${xmlEsc(title)}</title>
    <link>${xmlEsc(SITE)}</link>
    <language>ru</language>
    <description>${xmlEsc(description)}</description>
    <atom:link href="${xmlEsc(DZEN_FEED_URL)}" rel="self" type="application/rss+xml"/>
    <lastBuildDate>${now}</lastBuildDate>
${itemsXml}
  </channel>
</rss>
`;
}

/** Список дат YYYY-MM-DD назад от якоря (включая якорь), timezone Europe/Moscow. */
export function dateKeysBack(anchorKey, count) {
  const out = [];
  const base = Date.parse(anchorKey + 'T12:00:00+03:00');
  for (let i = 0; i < count; i++) {
    const d = new Date(base - i * 86400000);
    out.push(d.toLocaleDateString('sv', { timeZone: 'Europe/Moscow' }));
  }
  return out;
}
