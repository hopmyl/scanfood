#!/usr/bin/env node
/**
 * Статические HTML для /blog и /blog/<slug> — HTTP 200 на GitHub Pages
 * и полный контент в первом HTML для поисковиков и Дзена.
 * Запускается после vite build (нужен dist/index.html как шаблон).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escHtml, formatDateRu, loadBlogPosts, todayMoscow } from './blog-lib.mjs';
import { SITE } from './tg-critic.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distIndex = resolve(ROOT, 'dist/index.html');
const distRoot = resolve(ROOT, 'dist');

if (!existsSync(distIndex)) {
  console.error('[gen-blog-pages] нет dist/index.html — сначала vite build');
  process.exit(1);
}

const template = readFileSync(distIndex, 'utf8');
const posts = loadBlogPosts({ root: ROOT, includeDrafts: false, asOfDate: todayMoscow() });

function patchMeta(html, { title, description, canonical, image, type = 'article', jsonLd, articleHtml }) {
  let out = html;
  out = out.replace(/<title>[^<]*<\/title>/, `<title>${escHtml(title)}</title>`);
  out = out.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/>/,
    `<meta name="description" content="${escHtml(description)}" />`,
  );
  out = out.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/>/,
    `<link rel="canonical" href="${escHtml(canonical)}" />`,
  );
  out = out.replace(
    /<meta\s+property="og:type"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:type" content="${escHtml(type)}" />`,
  );
  out = out.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:title" content="${escHtml(title)}" />`,
  );
  out = out.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:description" content="${escHtml(description)}" />`,
  );
  out = out.replace(
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:url" content="${escHtml(canonical)}" />`,
  );
  out = out.replace(
    /<meta\s+property="og:image"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:image" content="${escHtml(image)}" />`,
  );
  out = out.replace(
    /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:title" content="${escHtml(title)}" />`,
  );
  out = out.replace(
    /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:description" content="${escHtml(description)}" />`,
  );
  out = out.replace(
    /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:image" content="${escHtml(image)}" />`,
  );

  if (jsonLd && !out.includes('application/ld+json')) {
    out = out.replace('</head>', `    <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>\n  </head>`);
  }

  const prerenderStyle = `<style>
      .blog-prerender{font-family:system-ui,sans-serif;max-width:44rem;margin:0 auto;padding:1rem 1.25rem 2rem;line-height:1.6;color:#1a1a1a}
      .blog-prerender img{max-width:100%;height:auto;border-radius:12px}
      html.app-ready .blog-prerender{display:none}
    </style>`;
  if (!out.includes('blog-prerender')) {
    out = out.replace('</head>', `    ${prerenderStyle}\n  </head>`);
  }

  out = out.replace('<div id="root"></div>', `${articleHtml}\n    <div id="root"></div>`);
  return out;
}

// 1. Индексная страница блога: dist/blog.html → clean URL /blog
const blogItemsHtml = posts.length
  ? posts
      .map(
        (p) =>
          `        <li><a href="/blog/${escHtml(p.slug)}">${escHtml(p.title)}</a> — ${escHtml(formatDateRu(p.date))}<p>${escHtml(p.description)}</p></li>`,
      )
      .join('\n')
  : '        <li>Скоро здесь появятся первые статьи.</li>';

const indexHtml = patchMeta(template, {
  title: 'Блог СканРецепт — статьи о готовке, продуктах и рецептах',
  description: 'Полезные статьи о том, как готовить из того, что есть дома, хранить продукты и экономить время на кухне.',
  canonical: `${SITE}/blog`,
  image: `${SITE}/icons/icon-512.png`,
  type: 'website',
  jsonLd: {
    '@context': 'https://schema.org',
    '@type': 'Blog',
    name: 'Блог СканРецепт',
    url: `${SITE}/blog`,
    inLanguage: 'ru',
  },
  articleHtml: `
    <article id="blog-prerender" class="blog-prerender">
      <header>
        <p><a href="/">СканРецепт</a></p>
        <h1>Блог СканРецепт</h1>
        <p>Статьи о готовке, хранении продуктов и удобном планировании ужинов.</p>
      </header>
      <ul>
${blogItemsHtml}
      </ul>
    </article>`,
});
writeFileSync(resolve(distRoot, 'blog.html'), indexHtml, 'utf8');

// 2. Страницы статей: dist/blog/<slug>.html → clean URL /blog/<slug>
const blogDir = resolve(distRoot, 'blog');
if (existsSync(blogDir)) {
  rmSync(blogDir, { recursive: true, force: true });
}
mkdirSync(blogDir, { recursive: true });

for (const post of posts) {
  const canonical = `${SITE}/blog/${post.slug}`;
  const imgUrl = `${SITE}${post.cover}`;
  const html = patchMeta(template, {
    title: `${post.title} | Блог СканРецепт`,
    description: post.description,
    canonical,
    image: imgUrl,
    type: 'article',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: post.title,
      description: post.description,
      image: [imgUrl],
      datePublished: post.date,
      inLanguage: 'ru',
      url: canonical,
      publisher: {
        '@type': 'Organization',
        name: 'СканРецепт',
        url: SITE,
      },
    },
    articleHtml: `
    <article id="blog-prerender" class="blog-prerender">
      <header>
        <p><a href="/">СканРецепт</a> · <a href="/blog">Блог</a></p>
        <h1>${escHtml(post.title)}</h1>
        <p>${escHtml(formatDateRu(post.date))} · ~${post.readTime} мин чтения</p>
      </header>
      <figure>
        <img src="${escHtml(imgUrl)}" alt="${escHtml(post.title)}" loading="eager" />
      </figure>
      ${post.html}
    </article>`,
  });
  writeFileSync(resolve(blogDir, `${post.slug}.html`), html, 'utf8');
}

console.log(`[gen-blog-pages] dist/blog.html + ${posts.length} страниц → dist/blog/<slug>.html`);
