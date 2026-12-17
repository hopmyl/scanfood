/**
 * Шаринг рецепта: страница поваренной книги + подпись со ссылками.
 * Готовый JPEG кладёт сборка в /share-cards/<id>.jpg; в dev рисуем canvas.
 * Открытый PRO-рецепт рисуется в браузере тем же макетом.
 */
import { CATEGORY_META, CUISINE_META, type Dish } from '../data/dishes';
import { dishImgJpgUrl, dishImgUrl, pluralRu } from './utils';

export const SHARE_SITE = 'https://scanrecipe.ru';
export const SHARE_TELEGRAM = 'https://t.me/scanrecipe';
export const SHARE_DZEN = 'https://dzen.ru/scanrecipe.ru';
export const SHARE_SLOGAN = 'Из того, что есть - в то, что вкусно';

const CARD_W = 720;
const CARD_H = 1280;
const SERIF = '"Liberation Serif", "Times New Roman", Times, serif';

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
const SLOGAN_COLOR = '#6b4e32';

const MARGIN = 54;
const RIGHT = 666;
const CONTENT_W = RIGHT - MARGIN;
const FOOTER_RULE_Y = 1211;
const CONTENT_LIMIT = 1196;
const PHOTO_MAX = 420;
const PHOTO_MIN = 168;
const MAT_PAD = 8;

export function scrubDash(s = ''): string {
  return s.replace(/\u2014/g, '-').replace(/\u2013/g, '-');
}

export function dishShareUrl(dish: Dish): string {
  return `${SHARE_SITE}/dish/${dish.id}`;
}

export function buildShareCaption(dish: Dish): string {
  const name = scrubDash(dish.nameRu);
  const bits = [
    dish.timeMin != null ? `${dish.timeMin} мин` : '',
    dish.kcal ? `${dish.kcal} ккал` : '',
  ].filter(Boolean);
  const head = bits.length ? `${name}: ${bits.join(', ')}.` : `${name}.`;
  return [
    `${head} ${SHARE_SLOGAN}.`,
    '',
    `Рецепт: ${dishShareUrl(dish)}`,
    `Сайт: ${SHARE_SITE}`,
    `Telegram: ${SHARE_TELEGRAM}`,
    `Дзен: ${SHARE_DZEN}`,
  ].join('\n');
}

function shareCardUrl(dish: Dish): string {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  return `${base}share-cards/${dish.id}.jpg`;
}

function assetBase(): string {
  return import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
}

function formatQty(ing: { qty?: number; unit?: string; note?: string }): string {
  if (ing.qty !== undefined) {
    const half = Math.round(ing.qty * 2) / 2;
    const q = Number.isInteger(half) ? String(half) : half.toFixed(1).replace('.', ',');
    return [q, ing.unit].filter(Boolean).join(' ');
  }
  return ing.note ? scrubDash(ing.note) : '';
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = scrubDash(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function loadDishPhoto(dish: Dish): Promise<HTMLImageElement | null> {
  return (await loadImage(dishImgUrl(dish.image))) ?? (await loadImage(dishImgJpgUrl(dish.image)));
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function cardKicker(dish: Dish): string {
  if (dish.category === 'breakfast') return 'РЕЦЕПТ НА ЗАВТРАК';
  if (dish.category === 'chicken' || dish.category === 'meat' || dish.category === 'fish' || dish.category === 'veg') {
    return 'РЕЦЕПТ НА УЖИН';
  }
  return 'РЕЦЕПТ';
}

function cardCaption(dish: Dish): string {
  const cuisine = dish.cuisine;
  if (cuisine && cuisine !== 'russian') return `${CUISINE_META[cuisine].labelRu} кухня`;
  return CATEGORY_META[dish.category]?.labelRu || 'Домашний рецепт';
}

function titleSize(name: string): number {
  if (name.length > 36) return 28;
  if (name.length > 26) return 32;
  return 36;
}

let serifReady: Promise<void> | null = null;

function ensureSerifFonts(): Promise<void> {
  if (serifReady) return serifReady;
  serifReady = (async () => {
    if (typeof FontFace === 'undefined' || !document.fonts) return;
    const base = assetBase();
    const faces: Array<[string, string, string]> = [
      ['400', 'normal', 'LiberationSerif-Regular.ttf'],
      ['700', 'normal', 'LiberationSerif-Bold.ttf'],
      ['400', 'italic', 'LiberationSerif-Italic.ttf'],
    ];
    await Promise.all(
      faces.map(async ([weight, style, file]) => {
        try {
          const face = new FontFace('Liberation Serif', `url(${base}fonts/${file})`, { weight, style });
          await face.load();
          document.fonts.add(face);
        } catch {
          /* системный serif остаётся запасным */
        }
      }),
    );
  })();
  return serifReady;
}

function dottedRule(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number) {
  ctx.save();
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 1;
  ctx.setLineDash([1.4, 3.2]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

type Layout = {
  photoY: number;
  photoX: number;
  photoW: number;
  photoH: number;
  contentBottom: number;
  overflow: boolean;
};

function paintCookbook(
  ctx: CanvasRenderingContext2D,
  dish: Dish,
  photo: HTMLImageElement | null,
  logo: HTMLImageElement | null,
  photoH: number,
): Layout {
  const ings = dish.ingredients ?? [];
  const steps = dish.steps ?? [];
  const locked = ings.length === 0;
  const twoCol = ings.length >= 4;
  const name = scrubDash(dish.nameRu);
  const nameSize = titleSize(name);
  const meta = [
    dish.timeMin != null ? `${dish.timeMin} мин` : '',
    dish.kcal ? `${dish.kcal} ккал` : '',
    dish.servings
      ? `${dish.servings} ${pluralRu(dish.servings, 'порция', 'порции', 'порций')}`
      : '',
  ]
    .filter(Boolean)
    .join('  ·  ');

  ctx.fillStyle = OUTER;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.fillStyle = PAGE;
  ctx.fillRect(17, 17, 686, 1246);
  ctx.strokeStyle = MAT;
  ctx.lineWidth = 1;
  ctx.strokeRect(17.5, 17.5, 685, 1245);

  if (logo) {
    const mark = document.createElement('canvas');
    mark.width = 1024;
    mark.height = 1024;
    const markCtx = mark.getContext('2d');
    if (markCtx) {
      markCtx.drawImage(logo, 0, 0, 1024, 1024);
      ctx.drawImage(mark, 160, 153, 704, 708, 54, 32, 48, 48);
    } else {
      ctx.drawImage(logo, 42, 20, 72, 72);
    }
  }
  ctx.fillStyle = BRAND;
  ctx.font = `700 18px ${SERIF}`;
  ctx.textAlign = 'left';
  ctx.fillText('СканРецепт', 112, 64);
  ctx.fillStyle = MUTED;
  ctx.font = `13px ${SERIF}`;
  ctx.textAlign = 'right';
  ctx.fillText('scanrecipe.ru', RIGHT, 64);

  ctx.strokeStyle = RULE;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(MARGIN, 88);
  ctx.lineTo(RIGHT, 88);
  ctx.stroke();

  ctx.fillStyle = ACCENT;
  ctx.font = `12px ${SERIF}`;
  ctx.textAlign = 'left';
  ctx.fillText(cardKicker(dish), MARGIN, 116);

  ctx.fillStyle = INK;
  ctx.font = `700 ${nameSize}px ${SERIF}`;
  const titleLines = wrapText(ctx, name, CONTENT_W);
  let ty = 150;
  for (const ln of titleLines) {
    ctx.fillText(ln, MARGIN, ty);
    ty += nameSize + 4;
  }
  if (meta) {
    ctx.fillStyle = META;
    ctx.font = `italic 15px ${SERIF}`;
    ctx.fillText(meta, MARGIN, ty);
    ty += 18;
  }

  const matY = ty + 10;
  const matH = photoH > 0 ? photoH + MAT_PAD * 2 : 0;
  const photoX = MARGIN + MAT_PAD;
  const photoY = matY + MAT_PAD;
  const photoW = CONTENT_W - MAT_PAD * 2;
  if (matH) {
    ctx.fillStyle = MAT;
    ctx.fillRect(MARGIN, matY, CONTENT_W, matH);
    if (photo) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(photoX, photoY, photoW, photoH);
      ctx.clip();
      drawCover(ctx, photo, photoX, photoY, photoW, photoH);
      ctx.restore();
    }
  }

  ty = matY + matH + 28;
  ctx.fillStyle = MUTED;
  ctx.font = `italic 14px ${SERIF}`;
  ctx.textAlign = 'center';
  ctx.fillText(scrubDash(cardCaption(dish)), 360, ty);
  ty += 28;
  ctx.textAlign = 'left';

  if (locked) {
    ctx.fillStyle = ACCENT;
    ctx.font = `700 20px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.fillText('Авторский рецепт PRO', 360, ty + 8);
    ty += 36;
    ctx.fillStyle = MUTED;
    ctx.font = `italic 16px ${SERIF}`;
    ctx.fillText(
      `${dish.ingCount ?? 0} ингредиентов и ${dish.stepCount ?? 0} шагов на scanrecipe.ru`,
      360,
      ty,
    );
    ty += 24;
    ctx.textAlign = 'left';
  } else {
    ctx.fillStyle = BRAND;
    ctx.font = `700 20px ${SERIF}`;
    ctx.fillText('Ингредиенты', MARGIN, ty);
    const ingHeadW = ctx.measureText('Ингредиенты').width;
    ctx.strokeStyle = MAT;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(MARGIN, ty + 8);
    ctx.lineTo(MARGIN + ingHeadW, ty + 8);
    ctx.stroke();
    ty += 32;

    ctx.font = `16px ${SERIF}`;
    if (twoCol) {
      const mid = Math.ceil(ings.length / 2);
      const cols = [ings.slice(0, mid), ings.slice(mid)];
      const colX = [MARGIN, 372];
      const colR = [348, RIGHT];
      let maxY = ty;
      cols.forEach((col, ci) => {
        let cy = ty;
        for (const ing of col) {
          const qty = formatQty(ing);
          ctx.font = `16px ${SERIF}`;
          const qtyW = qty ? ctx.measureText(qty).width + 12 : 0;
          const nameLines = wrapText(ctx, ing.name, colR[ci] - colX[ci] - qtyW);
          nameLines.forEach((ln, li) => {
            ctx.fillStyle = INK;
            ctx.font = `16px ${SERIF}`;
            ctx.textAlign = 'left';
            ctx.fillText(ln, colX[ci], cy);
            if (li === 0 && qty) {
              ctx.fillStyle = QTY;
              ctx.textAlign = 'right';
              ctx.fillText(qty, colR[ci], cy);
              ctx.textAlign = 'left';
            }
            if (li < nameLines.length - 1) cy += 20;
          });
          dottedRule(ctx, colX[ci], colR[ci], cy + 8);
          cy += 28;
        }
        if (cy > maxY) maxY = cy;
      });
      ty = maxY + 10;
    } else {
      for (const ing of ings) {
        const qty = formatQty(ing);
        ctx.fillStyle = INK;
        ctx.font = `16px ${SERIF}`;
        ctx.textAlign = 'left';
        ctx.fillText(scrubDash(ing.name), MARGIN, ty, qty ? CONTENT_W - 90 : CONTENT_W);
        if (qty) {
          ctx.fillStyle = QTY;
          ctx.textAlign = 'right';
          ctx.fillText(qty, RIGHT, ty);
          ctx.textAlign = 'left';
        }
        dottedRule(ctx, MARGIN, RIGHT, ty + 8);
        ty += 28;
      }
      ty += 10;
    }

    ctx.fillStyle = BRAND;
    ctx.font = `700 20px ${SERIF}`;
    ctx.fillText('Приготовление', MARGIN, ty);
    const stepHeadW = ctx.measureText('Приготовление').width;
    ctx.strokeStyle = MAT;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(MARGIN, ty + 8);
    ctx.lineTo(MARGIN + stepHeadW, ty + 8);
    ctx.stroke();
    ty += 34;

    steps.forEach((step, i) => {
      ctx.fillStyle = ACCENT;
      ctx.font = `700 16px ${SERIF}`;
      ctx.fillText(`${i + 1}.`, MARGIN, ty);
      ctx.fillStyle = INK;
      ctx.font = `16px ${SERIF}`;
      const lines = wrapText(ctx, step, CONTENT_W - 28);
      lines.forEach((ln) => {
        ctx.fillText(ln, MARGIN + 28, ty);
        ty += 22;
      });
      ty += 8;
    });
  }

  ctx.setLineDash([]);
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(MARGIN, FOOTER_RULE_Y);
  ctx.lineTo(RIGHT, FOOTER_RULE_Y);
  ctx.stroke();
  ctx.fillStyle = SLOGAN_COLOR;
  ctx.font = `italic 14px ${SERIF}`;
  ctx.textAlign = 'left';
  ctx.fillText(SHARE_SLOGAN, MARGIN, 1234);
  ctx.font = `13px ${SERIF}`;
  ctx.textAlign = 'right';
  ctx.fillText('scanrecipe.ru', RIGHT, 1234);

  return {
    photoY,
    photoX,
    photoW,
    photoH,
    contentBottom: ty,
    overflow: ty > CONTENT_LIMIT,
  };
}

async function renderShareCardBlob(dish: Dish): Promise<Blob> {
  await ensureSerifFonts();
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');

  const photo = await loadDishPhoto(dish);
  const logo = await loadImage(`${assetBase()}share-card-logo.svg`);
  const locked = (dish.ingredients ?? []).length === 0;
  let photoH = photo ? (locked ? PHOTO_MAX : 360) : 0;
  let laid = paintCookbook(ctx, dish, photo, logo, photoH);
  for (let i = 0; i < 10 && laid.overflow && photoH > PHOTO_MIN; i++) {
    photoH -= 24;
    laid = paintCookbook(ctx, dish, photo, logo, photoH);
  }
  if (photo && !laid.overflow) {
    const leftover = CONTENT_LIMIT - laid.contentBottom;
    if (leftover > 36 && photoH < PHOTO_MAX) {
      photoH = Math.min(PHOTO_MAX, photoH + leftover - 20);
      laid = paintCookbook(ctx, dish, photo, logo, photoH);
      if (laid.overflow && photoH > PHOTO_MIN) {
        photoH = Math.max(PHOTO_MIN, photoH - 24);
        laid = paintCookbook(ctx, dish, photo, logo, photoH);
      }
    }
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
  if (!blob) throw new Error('card blob');
  return blob;
}

export async function getShareCardBlob(dish: Dish): Promise<Blob> {
  const unlockedPro = dish.tier === 'pro' && (dish.ingredients?.length ?? 0) > 0;
  if (!unlockedPro) {
    try {
      const res = await fetch(shareCardUrl(dish));
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 1000) return blob;
      }
    } catch {
      /* в dev готовой карточки нет, рисуем на canvas */
    }
  }
  return renderShareCardBlob(dish);
}

function cardKey(dish: Dish): string {
  return `${dish.id}:${dish.ingredients?.length ?? 0}:${dish.steps?.length ?? 0}`;
}

const cardCache = new Map<string, Promise<Blob>>();

function ensureShareCardBlob(dish: Dish): Promise<Blob> {
  const key = cardKey(dish);
  const hit = cardCache.get(key);
  if (hit) return hit;
  const pending = getShareCardBlob(dish).catch((err) => {
    cardCache.delete(key);
    throw err;
  });
  cardCache.set(key, pending);
  return pending;
}

/** Готовим JPEG заранее, чтобы navigator.share вызвался в том же нажатии. */
export function prefetchShareCard(dish: Dish): void {
  void ensureShareCardBlob(dish);
}

function cardFile(dish: Dish, blob: Blob): File {
  const jpeg = blob.type === 'image/jpeg' ? blob : blob.slice(0, blob.size, 'image/jpeg');
  return new File([jpeg], `${dish.id}-scanrecipe.jpg`, { type: 'image/jpeg' });
}

function canShareFiles(file: File): boolean {
  if (typeof navigator.share !== 'function') return false;
  if (typeof navigator.canShare !== 'function') return true;
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

function showCardImage(blob: Blob, filename: string) {
  downloadBlob(blob, filename);
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener');
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function shareDishCard(dish: Dish): Promise<'shared' | 'saved' | 'cancelled'> {
  const caption = buildShareCaption(dish);
  const blob = await ensureShareCardBlob(dish);
  const file = cardFile(dish, blob);

  // Телефон должен получить сам JPEG. Запасной share только с текстом и URL
  // открывает превью ссылки, и карточка в чат не попадает.
  if (canShareFiles(file)) {
    const withCaption: ShareData = {
      title: scrubDash(dish.nameRu),
      text: caption,
      files: [file],
    };
    const payload =
      typeof navigator.canShare === 'function' && !navigator.canShare(withCaption)
        ? { title: scrubDash(dish.nameRu), files: [file] }
        : withCaption;
    try {
      await navigator.share(payload);
      if (!payload.text) {
        try {
          await navigator.clipboard.writeText(caption);
        } catch {
          /* подпись можно скопировать отдельно */
        }
      }
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
    }
  }

  if (typeof navigator.share === 'function') showCardImage(blob, file.name);
  else downloadBlob(blob, file.name);
  try {
    await navigator.clipboard.writeText(caption);
  } catch {
    /* буфер может быть недоступен, картинка уже сохранена */
  }
  return 'saved';
}
