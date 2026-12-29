/**
 * SEO-тексты и разметка для статических страниц рецептов (build time).
 */

export const SITE = 'https://scanrecipe.ru';

export function htmlEsc(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatIngLine(ing) {
  if (ing.qty != null) {
    const q = Number.isInteger(ing.qty) ? String(ing.qty) : String(ing.qty).replace('.', ',');
    const unit = ing.unit ? ` ${ing.unit}` : '';
    return `${ing.name} — ${q}${unit}`;
  }
  return ing.note ? `${ing.name} (${ing.note})` : ing.name;
}

/** Чуть развернуть шаг, не добавляя новых продуктов и времени. */
export function expandStep(step, stepIndex, ingredients) {
  let t = String(step).trim().replace(/\s+/g, ' ');
  const names = ingredients.map((i) => i.name.toLowerCase());
  const lower = t.toLowerCase();

  const frying = /жар|обжар|поджар|пассер/i.test(lower);
  if (stepIndex === 0 && frying && names.some((n) => lower.includes(n.split(/[\s,]+/)[0]))) {
    if (!/^на\s/i.test(t) && !/сковород/i.test(t)) {
      t = `На сковороде ${t.charAt(0).toLowerCase()}${t.slice(1)}`;
    }
  }

  if (!/[.!?…]$/.test(t)) t += '.';
  return t;
}

export function dishPageTitle(dish) {
  return `${dish.nameRu} — рецепт | СканРецепт`;
}

export function dishPageDescription(dish) {
  const time = dish.timeMin != null ? `~${dish.timeMin}` : '~?';
  return `${dish.nameRu}: ${time} мин, ${dish.kcal} ккал на порцию. Шаги и ингредиенты в СканРецепт.`;
}

export function dishCanonicalPath(dish) {
  return `/dish/${dish.id}`;
}

export function dishImageUrl(dish) {
  const path = dish.image?.startsWith('/') ? dish.image : `/${dish.image || ''}`;
  return `${SITE}${path}`;
}

/** Карточка рецепта для превью ссылки в Telegram, Дзене и мессенджерах. */
export function dishShareCardUrl(dish) {
  return `${SITE}/share-cards/${dish.id}.jpg`;
}

export function isoDurationMinutes(min) {
  if (min == null || !Number.isFinite(min) || min <= 0) return undefined;
  return `PT${Math.round(min)}M`;
}

export function buildRecipeJsonLd(dish, steps, ingredientLines, categoryMeta = {}) {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name: dish.nameRu,
    image: [dishImageUrl(dish)],
    description: dishPageDescription(dish),
    inLanguage: 'ru',
    url: `${SITE}${dishCanonicalPath(dish)}`,
  };
  const duration = isoDurationMinutes(dish.timeMin);
  if (duration) data.totalTime = duration;
  if (dish.kcal) {
    data.nutrition = {
      '@type': 'NutritionInformation',
      calories: `${dish.kcal} calories`,
    };
  }
  const servings = dish.servings ?? 1;
  data.recipeYield = `${servings} ${servings === 1 ? 'порция' : servings < 5 ? 'порции' : 'порций'}`;
  if (ingredientLines.length) data.recipeIngredient = ingredientLines;
  if (steps.length) {
    data.recipeInstructions = steps.map((text) => ({
      '@type': 'HowToStep',
      text,
    }));
  }
  const cat = categoryMeta[dish.category];
  if (cat?.labelRu) data.recipeCategory = cat.labelRu;
  return data;
}

export function staticArticleHtml(dish, steps, ingredientLines, categoryMeta = {}) {
  const cat = categoryMeta[dish.category];
  const metaBits = [
    cat?.labelRu,
    dish.timeMin != null ? `~${dish.timeMin} мин` : '',
    `${dish.kcal} ккал на порцию`,
  ].filter(Boolean);
  const ingItems = ingredientLines.length
    ? ingredientLines.map((line) => `      <li>${htmlEsc(line)}</li>`).join('\n')
    : '      <li>Ингредиенты доступны в полной версии рецепта в приложении.</li>';
  const stepItems = steps.length
    ? steps.map((s, i) => `      <li>${htmlEsc(s)}</li>`).join('\n')
    : '      <li>Шаги приготовления доступны в полной версии рецепта в приложении.</li>';

  return `
    <article id="dish-prerender" class="dish-prerender">
      <header>
        <p><a href="/">СканРецепт</a></p>
        <h1>${htmlEsc(dish.nameRu)}</h1>
        <p>${htmlEsc(metaBits.join(' · '))}</p>
      </header>
      <figure>
        <img src="${htmlEsc(dishImageUrl(dish))}" alt="${htmlEsc(dish.nameRu)}" width="640" height="480" loading="eager" />
      </figure>
      <h2>Ингредиенты</h2>
      <ul>
${ingItems}
      </ul>
      <h2>Приготовление</h2>
      <ol>
${stepItems}
      </ol>
    </article>`;
}

/** Патч built index.html: head + статическое тело рецепта. */
export function patchIndexHtml(template, dish, categoryMeta = {}) {
  const ingredients = dish.ingredients ?? [];
  const rawSteps = dish.steps ?? [];
  const ingredientLines = ingredients.map(formatIngLine);
  const steps =
    rawSteps.length > 0
      ? rawSteps.map((s, i) => expandStep(s, i, ingredients))
      : [];
  const title = dishPageTitle(dish);
  const description = dishPageDescription(dish);
  const canonical = `${SITE}${dishCanonicalPath(dish)}`;
  const image = dishShareCardUrl(dish);
  const jsonLd = buildRecipeJsonLd(dish, steps, ingredientLines, categoryMeta);
  const article = staticArticleHtml(dish, steps, ingredientLines, categoryMeta);

  let html = template;

  html = html.replace(/<title>[^<]*<\/title>/, `<title>${htmlEsc(title)}</title>`);

  html = html.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/>/,
    `<meta name="description" content="${htmlEsc(description)}" />`,
  );

  html = html.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/>/,
    `<link rel="canonical" href="${htmlEsc(canonical)}" />`,
  );

  html = html.replace(
    /<meta\s+property="og:type"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:type" content="article" />`,
  );
  html = html.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:title" content="${htmlEsc(title)}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:description" content="${htmlEsc(description)}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:url" content="${htmlEsc(canonical)}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:image"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:image" content="${htmlEsc(image)}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:image:width"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:image:width" content="720" />`,
  );
  html = html.replace(
    /<meta\s+property="og:image:height"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:image:height" content="1280" />`,
  );

  html = html.replace(
    /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:title" content="${htmlEsc(title)}" />`,
  );
  html = html.replace(
    /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:description" content="${htmlEsc(description)}" />`,
  );
  html = html.replace(
    /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:image" content="${htmlEsc(image)}" />`,
  );
  html = html.replace(
    /<meta\s+name="twitter:card"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:card" content="summary_large_image" />`,
  );

  const ldScript = `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`;
  if (!html.includes('application/ld+json')) {
    html = html.replace('</head>', `    ${ldScript}\n  </head>`);
  }

  const prerenderStyle = `<style>
      .dish-prerender{font-family:system-ui,sans-serif;max-width:42rem;margin:0 auto;padding:1rem 1.25rem 2rem;line-height:1.5;color:#1a1a1a}
      .dish-prerender img{max-width:100%;height:auto;border-radius:12px}
      html.app-ready .dish-prerender{display:none}
    </style>`;
  if (!html.includes('dish-prerender')) {
    html = html.replace('</head>', `    ${prerenderStyle}\n  </head>`);
  }

  html = html.replace('<div id="root"></div>', `${article}\n    <div id="root"></div>`);

  return html;
}