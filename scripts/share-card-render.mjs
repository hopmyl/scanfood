/**
 * Карточка рецепта: страница поваренной книги, 720x1280, одна страница.
 * Рендер через SVG + sharp, чтобы сборка не зависела от Chrome.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FONT_DIR = join(ROOT, 'scripts', 'share-card-fonts');
const FONT = 'Liberation Serif';

export const SHARE_CARD_W = 720;
export const SHARE_CARD_H = 1280;
export const SHARE_SLOGAN = 'Из того, что есть - в то, что вкусно';

const PAGE = '#fbf6ec';
const OUTER = '#f3ead8';
const RULE = '#d9c7a8';
const MAT = '#e0d0b4';
const INK = '#2a1c12';
const BRAND = '#5c3b22';
const MUTED = '#8a7050';
const META = '#7a5a38';
const ACCENT = '#9a3412';
const QTY = '#917050';
const SLOGAN = '#6b4e32';

const MARGIN = 54;
const RIGHT = 666;
const CONTENT_W = RIGHT - MARGIN;
const FOOTER_RULE_Y = 1211;
const CONTENT_LIMIT = 1196;
const PHOTO_MAX = 420;
const PHOTO_MIN = 168;
const MAT_PAD = 8;

const CUISINE_RU = {
  russian: 'Русская',
  mediterranean: 'Средиземноморская',
  italian: 'Итальянская',
  thai: 'Тайская',
  chinese: 'Китайская',
  japanese: 'Японская',
  american: 'Американская',
  mexican: 'Мексиканская',
  indian: 'Индийская',
  korean: 'Корейская',
};

const CATEGORY_RU = {
  breakfast: 'Завтраки и перекусы',
  chicken: 'Курица',
  meat: 'Мясо',
  fish: 'Рыба и морепродукты',
  veg: 'Вегетарианское',
  soups: 'Супы',
  salads: 'Салаты и закуски',
  baking: 'Выпечка и десерты',
};

let fontsReady = false;

export function ensureShareCardFonts() {
  if (fontsReady) return;
  const conf = join(tmpdir(), 'scanfood-share-card-fonts.conf');
  writeFileSync(
    conf,
    `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>${FONT_DIR}</dir>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
</fontconfig>
`,
    'utf8',
  );
  process.env.FONTCONFIG_FILE = conf;
  fontsReady = true;
}

export function scrubDash(s = '') {
  return String(s).replace(/\u2014/g, '-').replace(/\u2013/g, '-');
}

function esc(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrap(text, maxChars) {
  const words = scrubDash(text).trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function formatQty(ing) {
  if (ing?.qty != null) {
    const q = Number.isInteger(ing.qty) ? String(ing.qty) : String(ing.qty).replace('.', ',');
    return ing.unit ? `${q} ${ing.unit}` : q;
  }
  return ing?.note ? scrubDash(ing.note) : '';
}

function pluralPorcii(n) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return `${n} порция`;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 > 20)) return `${n} порции`;
  return `${n} порций`;
}

function dishPhotoPath(dish) {
  const rel = String(dish.image || `/dishes/${dish.id}.jpg`).replace(/^\//, '');
  const abs = join(ROOT, 'public', rel);
  if (existsSync(abs)) return abs;
  const jpg = join(ROOT, 'public', 'dishes', `${dish.id}.jpg`);
  return existsSync(jpg) ? jpg : null;
}

function cardKicker(dish) {
  if (dish.category === 'breakfast') return 'РЕЦЕПТ НА ЗАВТРАК';
  if (dish.category === 'chicken' || dish.category === 'meat' || dish.category === 'fish' || dish.category === 'veg') {
    return 'РЕЦЕПТ НА УЖИН';
  }
  return 'РЕЦЕПТ';
}

function cardCaption(dish) {
  const cuisine = dish.cuisine;
  if (cuisine && cuisine !== 'russian' && CUISINE_RU[cuisine]) return `${CUISINE_RU[cuisine]} кухня`;
  return CATEGORY_RU[dish.category] || 'Домашний рецепт';
}

function titleSize(name) {
  if (name.length > 36) return 28;
  if (name.length > 26) return 32;
  return 36;
}

function titleChars(size) {
  return size >= 36 ? 28 : size >= 32 ? 32 : 36;
}

function textWidth(text, size) {
  return scrubDash(text).length * size * 0.52;
}

function nameWrapChars(colW, qty, size) {
  const reserve = qty ? Math.max(58, textWidth(qty, size) + 12) : 0;
  return Math.max(12, Math.floor((colW - reserve) / (size * 0.52)));
}

function layoutCard(dish, photoH) {
  const ings = dish.ingredients ?? [];
  const steps = dish.steps ?? [];
  const locked = ings.length === 0;
  const twoCol = ings.length >= 4;
  const name = scrubDash(dish.nameRu || '');
  const nameSize = titleSize(name);
  const titleLines = wrap(name, titleChars(nameSize));
  const meta = [
    dish.timeMin != null ? `${dish.timeMin} мин` : '',
    dish.kcal ? `${dish.kcal} ккал` : '',
    dish.servings ? pluralPorcii(dish.servings) : '',
  ]
    .filter(Boolean)
    .join('  ·  ');
  const caption = scrubDash(cardCaption(dish));
  const kicker = cardKicker(dish);

  const parts = [];
  const add = (s) => parts.push(s);

  add(`<rect width="${SHARE_CARD_W}" height="${SHARE_CARD_H}" fill="${OUTER}"/>`);
  add(`<rect x="17" y="17" width="686" height="1246" fill="${PAGE}" stroke="${MAT}" stroke-width="1"/>`);

  add(
    `<text x="112" y="64" font-family="${FONT}" font-weight="700" font-size="18" fill="${BRAND}">СканРецепт</text>`,
  );
  add(
    `<text x="${RIGHT}" y="64" text-anchor="end" font-family="${FONT}" font-size="13" fill="${MUTED}">scanrecipe.ru</text>`,
  );
  add(`<line x1="${MARGIN}" y1="88" x2="${RIGHT}" y2="88" stroke="${RULE}" stroke-width="1"/>`);

  add(
    `<text x="${MARGIN}" y="116" font-family="${FONT}" font-size="12" fill="${ACCENT}" letter-spacing="2.4">${esc(kicker)}</text>`,
  );

  let ty = 150;
  for (const ln of titleLines) {
    add(
      `<text x="${MARGIN}" y="${ty}" font-family="${FONT}" font-weight="700" font-size="${nameSize}" fill="${INK}">${esc(ln)}</text>`,
    );
    ty += nameSize + 4;
  }
  if (meta) {
    add(
      `<text x="${MARGIN}" y="${ty}" font-family="${FONT}" font-style="italic" font-size="15" fill="${META}">${esc(meta)}</text>`,
    );
    ty += 18;
  }

  const photoY = ty + 10;
  const matH = photoH > 0 ? photoH + MAT_PAD * 2 : 0;
  if (matH) {
    add(`<rect x="${MARGIN}" y="${photoY}" width="${CONTENT_W}" height="${matH}" fill="${MAT}"/>`);
  }

  ty = photoY + matH + 28;
  if (caption) {
    add(
      `<text x="360" y="${ty}" text-anchor="middle" font-family="${FONT}" font-style="italic" font-size="14" fill="${MUTED}">${esc(caption)}</text>`,
    );
    ty += 28;
  }

  if (locked) {
    add(
      `<text x="360" y="${ty + 8}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="20" fill="${ACCENT}">Авторский рецепт PRO</text>`,
    );
    ty += 36;
    const nIng = dish.ingCount ?? 0;
    const nStep = dish.stepCount ?? 0;
    add(
      `<text x="360" y="${ty}" text-anchor="middle" font-family="${FONT}" font-style="italic" font-size="16" fill="${MUTED}">${nIng} ингредиентов и ${nStep} шагов на scanrecipe.ru</text>`,
    );
    ty += 24;
  } else {
    add(
      `<text x="${MARGIN}" y="${ty}" font-family="${FONT}" font-weight="700" font-size="20" fill="${BRAND}">Ингредиенты</text>`,
    );
    const ingHeadW = Math.min(220, textWidth('Ингредиенты', 20) + 8);
    add(`<line x1="${MARGIN}" y1="${ty + 8}" x2="${MARGIN + ingHeadW}" y2="${ty + 8}" stroke="${MAT}" stroke-width="1.5"/>`);
    ty += 32;

    const ingFont = 16;
    const lineH = 28;
    if (twoCol) {
      const mid = Math.ceil(ings.length / 2);
      const cols = [ings.slice(0, mid), ings.slice(mid)];
      const colX = [MARGIN, 372];
      const colR = [348, RIGHT];
      let maxY = ty;
      cols.forEach((col, ci) => {
        let cy = ty;
        const colW = colR[ci] - colX[ci];
        for (const ing of col) {
          const qty = formatQty(ing);
          const nameLines = wrap(ing.name, nameWrapChars(colW, qty, ingFont));
          nameLines.forEach((ln, li) => {
            add(
              `<text x="${colX[ci]}" y="${cy}" font-family="${FONT}" font-size="${ingFont}" fill="${INK}">${esc(ln)}</text>`,
            );
            if (li === 0 && qty) {
              add(
                `<text x="${colR[ci]}" y="${cy}" text-anchor="end" font-family="${FONT}" font-size="${ingFont}" fill="${QTY}">${esc(qty)}</text>`,
              );
            }
            if (li < nameLines.length - 1) cy += 20;
          });
          add(
            `<line x1="${colX[ci]}" y1="${cy + 8}" x2="${colR[ci]}" y2="${cy + 8}" stroke="${RULE}" stroke-width="1" stroke-dasharray="1.4 3.2"/>`,
          );
          cy += lineH;
        }
        if (cy > maxY) maxY = cy;
      });
      ty = maxY + 10;
    } else {
      for (const ing of ings) {
        const qty = formatQty(ing);
        add(
          `<text x="${MARGIN}" y="${ty}" font-family="${FONT}" font-size="${ingFont}" fill="${INK}">${esc(scrubDash(ing.name))}</text>`,
        );
        if (qty) {
          add(
            `<text x="${RIGHT}" y="${ty}" text-anchor="end" font-family="${FONT}" font-size="${ingFont}" fill="${QTY}">${esc(qty)}</text>`,
          );
        }
        add(
          `<line x1="${MARGIN}" y1="${ty + 8}" x2="${RIGHT}" y2="${ty + 8}" stroke="${RULE}" stroke-width="1" stroke-dasharray="1.4 3.2"/>`,
        );
        ty += lineH;
      }
      ty += 10;
    }

    add(
      `<text x="${MARGIN}" y="${ty}" font-family="${FONT}" font-weight="700" font-size="20" fill="${BRAND}">Приготовление</text>`,
    );
    const stepHeadW = Math.min(240, textWidth('Приготовление', 20) + 8);
    add(`<line x1="${MARGIN}" y1="${ty + 8}" x2="${MARGIN + stepHeadW}" y2="${ty + 8}" stroke="${MAT}" stroke-width="1.5"/>`);
    ty += 34;
    const stepChars = 54;
    for (let i = 0; i < steps.length; i++) {
      const lines = wrap(steps[i], stepChars);
      add(
        `<text x="${MARGIN}" y="${ty}" font-family="${FONT}" font-weight="700" font-size="16" fill="${ACCENT}">${i + 1}.</text>`,
      );
      lines.forEach((ln) => {
        add(
          `<text x="${MARGIN + 28}" y="${ty}" font-family="${FONT}" font-size="16" fill="${INK}">${esc(ln)}</text>`,
        );
        ty += 22;
      });
      ty += 8;
    }
  }

  add(`<line x1="${MARGIN}" y1="${FOOTER_RULE_Y}" x2="${RIGHT}" y2="${FOOTER_RULE_Y}" stroke="${RULE}" stroke-width="1"/>`);
  add(
    `<text x="${MARGIN}" y="1234" font-family="${FONT}" font-style="italic" font-size="14" fill="${SLOGAN}">${esc(SHARE_SLOGAN)}</text>`,
  );
  add(
    `<text x="${RIGHT}" y="1234" text-anchor="end" font-family="${FONT}" font-size="13" fill="${SLOGAN}">scanrecipe.ru</text>`,
  );

  const svg = `<?xml version="1.0"?><svg width="${SHARE_CARD_W}" height="${SHARE_CARD_H}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
  return {
    svg,
    photoY: photoY + MAT_PAD,
    photoX: MARGIN + MAT_PAD,
    photoW: CONTENT_W - MAT_PAD * 2,
    photoH,
    contentBottom: ty,
    overflow: ty > CONTENT_LIMIT,
  };
}

export async function renderShareCardJpeg(dish, outPath) {
  ensureShareCardFonts();
  const photoPath = dishPhotoPath(dish);
  const locked = !(dish.ingredients ?? []).length;
  let photoH = photoPath ? (locked ? PHOTO_MAX : 360) : 0;
  let laid = layoutCard(dish, photoH);
  for (let i = 0; i < 10 && laid.overflow && photoH > PHOTO_MIN; i++) {
    photoH -= 24;
    laid = layoutCard(dish, photoH);
  }
  if (photoPath && !laid.overflow) {
    const leftover = CONTENT_LIMIT - laid.contentBottom;
    if (leftover > 36 && photoH < PHOTO_MAX) {
      photoH = Math.min(PHOTO_MAX, photoH + leftover - 20);
      const grown = layoutCard(dish, photoH);
      if (!grown.overflow) laid = grown;
      else laid = layoutCard(dish, photoH - (grown.contentBottom - CONTENT_LIMIT) - 8);
    }
  }

  const base = await sharp(Buffer.from(laid.svg)).png().toBuffer();
  const layers = [];
  const logoSvg = join(ROOT, 'scripts', 'share-card-logo.svg');
  const logoRaster = await sharp(logoSvg).resize(1024, 1024).png().toBuffer();
  const logo = await sharp(logoRaster)
    .extract({ left: 160, top: 153, width: 704, height: 708 })
    .resize(48, 48)
    .png()
    .toBuffer();
  if (photoPath && laid.photoH > 0) {
    const photo = await sharp(photoPath)
      .resize(laid.photoW, laid.photoH, { fit: 'cover', position: 'centre' })
      .png()
      .toBuffer();
    layers.push({ input: photo, left: laid.photoX, top: laid.photoY });
  }
  layers.push({ input: logo, left: 54, top: 32 });

  mkdirSync(dirname(outPath), { recursive: true });
  await sharp(base).composite(layers).jpeg({ quality: 84, mozjpeg: true }).toFile(outPath);
  return { overflow: laid.overflow, contentBottom: laid.contentBottom };
}

export async function renderShareCardPng(dish, outPath) {
  const tmp = `${outPath}.jpg`;
  await renderShareCardJpeg(dish, tmp);
  await sharp(tmp).png().toFile(outPath);
}
