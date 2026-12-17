/**
 * Карточка рецепта «как игральная карта»: одна страница, все нужные данные.
 * Рендер через SVG + sharp, чтобы сборка не зависела от Chrome.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FONT_DIR = join(ROOT, 'scripts', 'share-card-fonts');
const FONT = 'Liberation Sans';

export const SHARE_CARD_W = 720;
export const SHARE_CARD_H = 1280;
export const SHARE_SLOGAN = 'Из того, что есть - в то, что вкусно';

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

function layoutCard(dish, photoH) {
  const ings = dish.ingredients ?? [];
  const steps = dish.steps ?? [];
  const locked = ings.length === 0;
  const twoCol = ings.length > 7;
  const name = scrubDash(dish.nameRu || '');
  const nameSize = name.length > 32 ? 26 : name.length > 24 ? 30 : 34;
  const meta = [
    dish.timeMin != null ? `${dish.timeMin} мин` : '',
    dish.kcal ? `${dish.kcal} ккал` : '',
    dish.servings ? pluralPorcii(dish.servings) : '',
  ]
    .filter(Boolean)
    .join('  ·  ');

  const parts = [];
  const add = (s) => parts.push(s);

  add(`<rect width="${SHARE_CARD_W}" height="${SHARE_CARD_H}" fill="#efe6d6"/>`);
  add(
    `<rect x="14" y="14" width="692" height="1252" rx="28" fill="#fffdf8" stroke="#2c2416" stroke-width="3"/>`,
  );
  add(
    `<rect x="22" y="22" width="676" height="1236" rx="22" fill="none" stroke="#c4a574" stroke-width="2"/>`,
  );

  const pip = (x, y, rot) => `
    <g transform="translate(${x} ${y}) rotate(${rot})">
      <text x="0" y="20" text-anchor="middle" font-family="${FONT}" font-size="16" fill="#9a3412">◆</text>
    </g>`;
  add(pip(44, 54, 0));
  add(pip(676, 1226, 180));

  add(
    `<text x="360" y="56" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="18" fill="#4d7c0f">СканРецепт</text>`,
  );

  const photoY = 72;
  add(`<rect x="40" y="${photoY}" width="640" height="${photoH}" rx="16" fill="#eef1ea"/>`);

  let ty = photoY + photoH + 38;
  add(
    `<text x="360" y="${ty}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="${nameSize}" fill="#292524">${esc(name)}</text>`,
  );
  ty += 24;
  if (meta) {
    add(
      `<text x="360" y="${ty}" text-anchor="middle" font-family="${FONT}" font-size="16" fill="#6b7280">${esc(meta)}</text>`,
    );
    ty += 10;
  }

  ty += 22;
  if (locked) {
    add(
      `<text x="360" y="${ty}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="18" fill="#b45309">Авторский рецепт PRO</text>`,
    );
    ty += 28;
    const nIng = dish.ingCount ?? 0;
    const nStep = dish.stepCount ?? 0;
    add(
      `<text x="360" y="${ty}" text-anchor="middle" font-family="${FONT}" font-size="16" fill="#6b7280">${nIng} ингредиентов и ${nStep} шагов на scanrecipe.ru</text>`,
    );
  } else {
    add(
      `<text x="40" y="${ty}" font-family="${FONT}" font-weight="700" font-size="13" fill="#4d7c0f" letter-spacing="1.6">ИНГРЕДИЕНТЫ</text>`,
    );

    const ingFont = twoCol ? 14 : 16;
    const lineH = twoCol ? 20 : 23;
    if (twoCol) {
      const mid = Math.ceil(ings.length / 2);
      const cols = [ings.slice(0, mid), ings.slice(mid)];
      const colX = [40, 368];
      const colW = 300;
      let maxY = ty;
      cols.forEach((col, ci) => {
        let cy = ty + 22;
        for (const ing of col) {
          const qty = formatQty(ing);
          const nameLines = wrap(ing.name, 13);
          nameLines.forEach((ln, li) => {
            add(
              `<text x="${colX[ci]}" y="${cy}" font-family="${FONT}" font-size="${ingFont}" fill="#292524">${esc(ln)}</text>`,
            );
            if (li === 0 && qty) {
              add(
                `<text x="${colX[ci] + colW}" y="${cy}" text-anchor="end" font-family="${FONT}" font-size="${ingFont}" fill="#6b7280">${esc(qty)}</text>`,
              );
            }
            cy += lineH;
          });
        }
        if (cy > maxY) maxY = cy;
      });
      ty = maxY + 8;
    } else {
      ty += 22;
      for (const ing of ings) {
        const qty = formatQty(ing);
        add(`<line x1="40" y1="${ty + 6}" x2="680" y2="${ty + 6}" stroke="#eeeae2" />`);
        add(
          `<text x="40" y="${ty}" font-family="${FONT}" font-size="${ingFont}" fill="#292524">${esc(scrubDash(ing.name))}</text>`,
        );
        if (qty) {
          add(
            `<text x="680" y="${ty}" text-anchor="end" font-family="${FONT}" font-size="${ingFont}" fill="#6b7280">${esc(qty)}</text>`,
          );
        }
        ty += lineH;
      }
      ty += 6;
    }

    add(
      `<text x="40" y="${ty}" font-family="${FONT}" font-weight="700" font-size="13" fill="#4d7c0f" letter-spacing="1.6">ПРИГОТОВЛЕНИЕ</text>`,
    );
    ty += 24;
    const stepChars = 50;
    for (let i = 0; i < steps.length; i++) {
      const lines = wrap(steps[i], stepChars);
      add(
        `<text x="40" y="${ty}" font-family="${FONT}" font-weight="700" font-size="15" fill="#4d7c0f">${i + 1}</text>`,
      );
      lines.forEach((ln) => {
        add(
          `<text x="62" y="${ty}" font-family="${FONT}" font-size="15" fill="#292524">${esc(ln)}</text>`,
        );
        ty += 20;
      });
      ty += 5;
    }
  }

  add(`<line x1="40" y1="1208" x2="680" y2="1208" stroke="#e4e6df"/>`);
  add(
    `<text x="40" y="1234" font-family="${FONT}" font-size="13" fill="#292524">${esc(SHARE_SLOGAN)}</text>`,
  );
  add(
    `<text x="640" y="1234" text-anchor="end" font-family="${FONT}" font-size="13" fill="#6b7280">scanrecipe.ru</text>`,
  );

  const svg = `<?xml version="1.0"?><svg width="${SHARE_CARD_W}" height="${SHARE_CARD_H}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
  return { svg, photoY, photoH, contentBottom: ty, overflow: ty > 1196 };
}

export async function renderShareCardJpeg(dish, outPath) {
  ensureShareCardFonts();
  const photoPath = dishPhotoPath(dish);
  const locked = !(dish.ingredients ?? []).length;
  const twoCol = (dish.ingredients ?? []).length > 7;
  let photoH = photoPath ? (locked ? 520 : twoCol ? 300 : 380) : 0;
  let laid = layoutCard(dish, photoH || 8);
  for (let i = 0; i < 4 && laid.overflow && photoH > 160; i++) {
    photoH -= 24;
    laid = layoutCard(dish, photoH);
  }
  if (photoPath && !laid.overflow) {
    const leftover = 1196 - laid.contentBottom;
    if (leftover > 48) {
      photoH += Math.min(leftover - 24, locked ? 80 : 140);
      const grown = layoutCard(dish, photoH);
      if (!grown.overflow) laid = grown;
    }
  }

  const base = await sharp(Buffer.from(laid.svg)).png().toBuffer();
  const layers = [];
  const logoSvg = join(ROOT, 'scripts', 'share-card-logo.svg');
  const logo = await sharp(logoSvg).resize(46, 46).png().toBuffer();
  const logoFlip = await sharp(logo).rotate(180).png().toBuffer();
  if (photoPath && photoH > 0) {
    const photo = await sharp(photoPath)
      .resize(640, photoH, { fit: 'cover', position: 'centre' })
      .png()
      .toBuffer();
    const mask = Buffer.from(
      `<svg width="640" height="${photoH}"><rect width="640" height="${photoH}" rx="16" fill="#fff"/></svg>`,
    );
    const rounded = await sharp(photo).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    layers.push({ input: rounded, left: 40, top: laid.photoY });
  }
  layers.push({ input: logo, left: 25, top: 26 });
  layers.push({ input: logoFlip, left: 649, top: 1208 });

  mkdirSync(dirname(outPath), { recursive: true });
  await sharp(base).composite(layers).jpeg({ quality: 84, mozjpeg: true }).toFile(outPath);
  return { overflow: laid.overflow, contentBottom: laid.contentBottom };
}

export async function renderShareCardPng(dish, outPath) {
  const tmp = `${outPath}.jpg`;
  await renderShareCardJpeg(dish, tmp);
  await sharp(tmp).png().toFile(outPath);
}
