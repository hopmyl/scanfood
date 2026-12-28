/**
 * Общая библиотека для блога СканРецепт (Markdown → HTML, загрузка, RSS Дзена).
 * Без внешних зависимостей — работает на Node 20+ (Windows и Linux CI).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SITE } from './tg-critic.mjs';

export const BLOG_DIR = 'content/blog';
export const BLOG_DATA_OUT = 'src/data/blog-posts.generated.ts';

/** Убрать длинные/средние тире для стиля Дзена. */
export function scrubAiDash(s = '') {
  return String(s).replace(/\u2014/g, '-').replace(/\u2013/g, '-');
}

export function escHtml(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function escXml(s = '') {
  return escHtml(s).replace(/'/g, '&apos;');
}

/** Сегодняшняя дата YYYY-MM-DD в Europe/Moscow. */
export function todayMoscow() {
  return new Date().toLocaleDateString('sv', { timeZone: 'Europe/Moscow' });
}

/** Парсер простого YAML frontmatter (строки, числа, массивы [a, b]). */
export function parseFrontmatter(raw) {
  const normalized = String(raw).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) {
    return { data: {}, body: normalized.trim() };
  }
  const data = {};
  for (const line of m[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(':');
    if (idx < 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();

    if (val.startsWith('[') && val.endsWith(']')) {
      data[key] = val
        .slice(1, -1)
        .split(',')
        .map((x) => x.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
    } else if (/^['"].*['"]$/.test(val)) {
      data[key] = val.slice(1, -1);
    } else if (/^-?\d+(\.\d+)?$/.test(val)) {
      data[key] = Number(val);
    } else {
      data[key] = val;
    }
  }
  return { data, body: m[2].trim() };
}

/** Инлайн-разметка Markdown (ссылки, **жирный**, *курсив*, `код`). */
function renderInline(text) {
  let out = escHtml(text);
  // Код — первым, чтобы не трогать содержимое
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Ссылки [текст](url) — разрешаем https://, http://, /, #
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
    const safeUrl = /^(https?:\/\/|\/|#)/i.test(url) ? url : '#';
    const isExt = /^https?:\/\//i.test(safeUrl) && !safeUrl.startsWith(SITE);
    const attrs = isExt ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${safeUrl}"${attrs}>${label}</a>`;
  });
  // Жирный и курсив
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return out;
}

/**
 * Компактный Markdown → HTML для статей блога и Дзена.
 * Выдаёт только чистые теги, которые поддерживаются и сайтом, и RSS Дзена:
 * h2, h3, p, ul/ol/li, blockquote, strong, em, a, code, hr.
 */
export function renderMarkdown(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Горизонтальная линия
    if (/^---+$/.test(trimmed)) {
      blocks.push('<hr/>');
      i++;
      continue;
    }

    // Заголовки
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = Math.min(3, Math.max(2, hMatch[1].length));
      blocks.push(`<h${level}>${renderInline(hMatch[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // Цитата
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(`<blockquote><p>${renderInline(quoteLines.join(' '))}</p></blockquote>`);
      continue;
    }

    // Маркированный список
    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^[-*]\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Нумерованный список
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Обычный абзац
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^---+$/.test(lines[i].trim())
    ) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push(`<p>${renderInline(para.join(' '))}</p>`);
  }

  return blocks.join('\n');
}

function estimateReadTime(body) {
  const words = String(body || '').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 180));
}

/**
 * Загрузить статьи из content/blog/*.md.
 * @param {object} opts
 * @param {string} opts.root - корень репозитория
 * @param {boolean} [opts.includeDrafts=false] - включать ли черновики (status=draft)
 * @param {string} [opts.asOfDate] - YYYY-MM-DD (публиковать только date <= asOfDate)
 */
export function loadBlogPosts({ root, includeDrafts = false, asOfDate = todayMoscow() } = {}) {
  const dir = resolve(root, BLOG_DIR);
  if (!existsSync(dir)) return [];

  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !f.startsWith('_'))
    .sort();

  const posts = [];
  for (const file of files) {
    const raw = readFileSync(join(dir, file), 'utf8');
    const { data, body } = parseFrontmatter(raw);
    const slug = String(data.slug || file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '')).trim();
    const status = String(data.status || 'draft').trim().toLowerCase();
    const date = String(data.date || '').trim();
    const title = String(data.title || '').trim();
    const description = String(data.description || '').trim();
    const cover = String(data.cover || '/icons/icon-512.png').trim();
    const tags = Array.isArray(data.tags) ? data.tags.map(String) : [];
    const relatedDishes = Array.isArray(data.relatedDishes) ? data.relatedDishes.map(String) : [];
    const readTime = Number(data.readTime) > 0 ? Number(data.readTime) : estimateReadTime(body);

    if (!slug || !title || !date || !body) {
      console.warn(`[blog] Пропущен ${file}: не хватает slug/title/date/body`);
      continue;
    }

    const isApproved = status === 'approved' || status === 'published';
    if (!includeDrafts && !isApproved) continue;
    if (asOfDate && date > asOfDate) continue;

    posts.push({
      slug,
      title,
      date,
      status,
      description: description || body.replace(/[#>*_`]/g, '').slice(0, 155).trim(),
      cover: cover.startsWith('/') ? cover : `/${cover}`,
      tags,
      relatedDishes,
      readTime,
      body,
      html: renderMarkdown(body),
      sourceFile: file,
    });
  }

  // Свежие сверху; при равной дате — по slug
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  return posts;
}

/** Превратить относительные ссылки /dish/... в абсолютные для RSS Дзена. */
function absolutizeLinks(html) {
  return html.replace(/href="\/(?!\/)/g, `href="${SITE}/`);
}

/** Формирование RFC822 pubDate для Europe/Moscow. */
export function blogRfc822(dateKey, hour = 11, minute = 0) {
  const d = new Date(`${dateKey}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+03:00`);
  return d.toUTCString().replace('GMT', '+0000');
}

/** Тип enclosure по расширению картинки. */
function coverMime(cover) {
  if (/\.webp$/i.test(cover)) return 'image/webp';
  if (/\.png$/i.test(cover)) return 'image/png';
  return 'image/jpeg';
}

/** Один <item> для RSS Дзена из статьи блога. */
export function buildBlogDzenItem(post, { mode = 'draft' } = {}) {
  const title = scrubAiDash(post.title);
  const link = `${SITE}/blog/${post.slug}`;
  const imgUrl = `${SITE}${post.cover}`;
  const description = scrubAiDash(post.description);
  const categories = ['format-article', 'blogs_only', 'index', 'comment-all'];
  if (mode === 'draft') categories.unshift('native-draft');

  const catsXml = categories.map((c) => `    <category>${escXml(c)}</category>`).join('\n');
  const bodyHtml = absolutizeLinks(scrubAiDash(post.html));

  const dzenHtml = [
    `<h1>${escXml(title)}</h1>`,
    `<figure><img src="${escXml(imgUrl)}"/></figure>`,
    bodyHtml,
    `<p>Оригинал статьи и интерактивный подбор рецептов по фото продуктов: <a href="${escXml(link)}">${escXml(link)}</a></p>`,
    `<p>Подписывайтесь на канал, чтобы не пропустить новые статьи и рецепты дня.</p>`,
  ].join('');

  return `  <item>
    <title>${escXml(title)}</title>
    <link>${escXml(link)}</link>
    <guid isPermaLink="true">${escXml(link)}</guid>
    <pubDate>${blogRfc822(post.date)}</pubDate>
${catsXml}
    <enclosure url="${escXml(imgUrl)}" type="${coverMime(post.cover)}"/>
    <description>${escXml(description)}</description>
    <content:encoded><![CDATA[${dzenHtml}]]></content:encoded>
  </item>`;
}

/** Форматирование русской даты из YYYY-MM-DD (например, «28 декабря 2026»). */
export function formatDateRu(dateKey) {
  const months = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
  ];
  const m = String(dateKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateKey;
  return `${Number(m[3])} ${months[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}
