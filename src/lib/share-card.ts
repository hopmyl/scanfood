/**
 * Шаринг рецепта: карточка «как игральная» + подпись со ссылками.
 * Готовый JPEG кладёт сборка в /share-cards/<id>.jpg; в dev рисуем canvas.
 */
import type { Dish } from '../data/dishes';
import { dishImgJpgUrl, dishImgUrl, pluralRu } from './utils';

export const SHARE_SITE = 'https://scanrecipe.ru';
export const SHARE_TELEGRAM = 'https://t.me/scanrecipe';
export const SHARE_DZEN = 'https://dzen.ru/scanrecipe.ru';
export const SHARE_SLOGAN = 'Из того, что есть - в то, что вкусно';

const CARD_W = 720;
const CARD_H = 1280;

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

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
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

async function renderShareCardBlob(dish: Dish): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');

  const photo = await loadDishPhoto(dish);
  const ings = dish.ingredients ?? [];
  const steps = dish.steps ?? [];
  const locked = ings.length === 0;
  const twoCol = ings.length > 7;
  const name = scrubDash(dish.nameRu);
  const photoH = photo ? (locked ? 520 : twoCol ? 300 : 380) : 0;

  ctx.fillStyle = '#efe6d6';
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  roundRect(ctx, 14, 14, 692, 1252, 28);
  ctx.fillStyle = '#fffdf8';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#2c2416';
  ctx.stroke();
  roundRect(ctx, 22, 22, 676, 1236, 22);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#c4a574';
  ctx.stroke();

  const logoBase = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  const logo = await loadImage(`${logoBase}share-card-logo.svg`);
  if (logo) {
    ctx.drawImage(logo, 25, 26, 46, 46);
    ctx.save();
    ctx.translate(672, 1231);
    ctx.rotate(Math.PI);
    ctx.drawImage(logo, -23, -23, 46, 46);
    ctx.restore();
  }
  ctx.fillStyle = '#9a3412';
  ctx.font = '16px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('◆', 44, 74);
  ctx.save();
  ctx.translate(676, 1226);
  ctx.rotate(Math.PI);
  ctx.fillText('◆', 0, 20);
  ctx.restore();

  ctx.fillStyle = '#4d7c0f';
  ctx.font = '700 18px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('СканРецепт', 360, 56);

  const photoY = 72;
  if (photo && photoH) {
    ctx.save();
    roundRect(ctx, 40, photoY, 640, photoH, 16);
    ctx.clip();
    drawCover(ctx, photo, 40, photoY, 640, photoH);
    ctx.restore();
  } else if (photoH) {
    roundRect(ctx, 40, photoY, 640, photoH, 16);
    ctx.fillStyle = '#eef1ea';
    ctx.fill();
  }

  let ty = photoY + (photoH || 8) + 38;
  ctx.fillStyle = '#292524';
  ctx.font = `700 ${name.length > 24 ? 30 : 34}px Inter, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(name, 360, ty, 600);
  ty += 24;
  const meta = [
    dish.timeMin != null ? `${dish.timeMin} мин` : '',
    dish.kcal ? `${dish.kcal} ккал` : '',
    dish.servings
      ? `${dish.servings} ${pluralRu(dish.servings, 'порция', 'порции', 'порций')}`
      : '',
  ]
    .filter(Boolean)
    .join('  ·  ');
  if (meta) {
    ctx.fillStyle = '#6b7280';
    ctx.font = '16px Inter, sans-serif';
    ctx.fillText(meta, 360, ty);
  }

  ty += 32;
  ctx.textAlign = 'left';
  if (locked) {
    ctx.fillStyle = '#b45309';
    ctx.font = '700 18px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Авторский рецепт PRO', 360, ty);
    ty += 28;
    ctx.fillStyle = '#6b7280';
    ctx.font = '16px Inter, sans-serif';
    ctx.fillText(
      `${dish.ingCount ?? 0} ингредиентов и ${dish.stepCount ?? 0} шагов на scanrecipe.ru`,
      360,
      ty,
    );
  } else {
    ctx.fillStyle = '#4d7c0f';
    ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText('ИНГРЕДИЕНТЫ', 40, ty);
    ty += 22;
    if (twoCol) {
      const mid = Math.ceil(ings.length / 2);
      const cols = [ings.slice(0, mid), ings.slice(mid)];
      const colX = [40, 368];
      let maxY = ty;
      cols.forEach((col, ci) => {
        let cy = ty;
        ctx.font = '14px Inter, sans-serif';
        for (const ing of col) {
          ctx.fillStyle = '#292524';
          ctx.fillText(scrubDash(ing.name), colX[ci], cy, 200);
          const qty = formatQty(ing);
          if (qty) {
            ctx.fillStyle = '#6b7280';
            ctx.textAlign = 'right';
            ctx.fillText(qty, colX[ci] + 300, cy);
            ctx.textAlign = 'left';
          }
          cy += 20;
        }
        if (cy > maxY) maxY = cy;
      });
      ty = maxY + 8;
    } else {
      ctx.font = '16px Inter, sans-serif';
      for (const ing of ings) {
        ctx.strokeStyle = '#eeeae2';
        ctx.beginPath();
        ctx.moveTo(40, ty + 6);
        ctx.lineTo(680, ty + 6);
        ctx.stroke();
        ctx.fillStyle = '#292524';
        ctx.fillText(scrubDash(ing.name), 40, ty);
        const qty = formatQty(ing);
        if (qty) {
          ctx.fillStyle = '#6b7280';
          ctx.textAlign = 'right';
          ctx.fillText(qty, 680, ty);
          ctx.textAlign = 'left';
        }
        ty += 23;
      }
      ty += 6;
    }

    ctx.fillStyle = '#4d7c0f';
    ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText('ПРИГОТОВЛЕНИЕ', 40, ty);
    ty += 24;
    ctx.font = '15px Inter, sans-serif';
    steps.forEach((step, i) => {
      ctx.fillStyle = '#4d7c0f';
      ctx.font = '700 15px Inter, sans-serif';
      ctx.fillText(String(i + 1), 40, ty);
      ctx.fillStyle = '#292524';
      ctx.font = '15px Inter, sans-serif';
      const lines = wrapText(ctx, step, 600);
      lines.forEach((ln) => {
        ctx.fillText(ln, 62, ty);
        ty += 20;
      });
      ty += 5;
    });
  }

  ctx.strokeStyle = '#e4e6df';
  ctx.beginPath();
  ctx.moveTo(40, 1208);
  ctx.lineTo(680, 1208);
  ctx.stroke();
  ctx.fillStyle = '#292524';
  ctx.font = '13px Inter, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(SHARE_SLOGAN, 40, 1234);
  ctx.fillStyle = '#6b7280';
  ctx.textAlign = 'right';
  ctx.fillText('scanrecipe.ru', 640, 1234);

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
