/** Склейка классов без внешних зависимостей */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Формат калорий: «~420 ккал» */
export function formatKcal(kcal: number): string {
  return `~${kcal} ккал`;
}

/**
 * Количество с учётом порций: 0,5-шаги до 10, дальше целые.
 * Десятичный разделитель — запятая (русская локаль).
 */
export function formatAmount(qty: number): string {
  const half = Math.round(qty * 2) / 2;
  if (half >= 10) return String(Math.round(half));
  const s = Number.isInteger(half) ? String(half) : half.toFixed(1);
  return s.replace('.', ',');
}

/** Счётные единицы в примечаниях: [1, 2–4, 5+] */
const NOTE_COUNT_UNITS: Array<[string, string, string]> = [
  ['ломтик', 'ломтика', 'ломтиков'],
  ['веточка', 'веточки', 'веточек'],
  ['булочка', 'булочки', 'булочек'],
  ['зубчик', 'зубчика', 'зубчиков'],
];

const NOTE_AMOUNT_RE = new RegExp(
  `(^|[^\\d.,])(\\d+(?:[.,]\\d+)?)\\s*(ст\\.\\s?л\\.|ч\\.\\s?л\\.|шт\\.?|кг|мл|г|л|см|${NOTE_COUNT_UNITS.flat().join('|')})(?![а-яё])`,
  'gi',
);

/** Пересчёт числа внутри примечания: «2 шт, отварная» → «4 шт, отварная» */
function scaleNote(note: string, scale: number): string {
  if (scale === 1) return note;
  return note.replace(NOTE_AMOUNT_RE, (_, before: string, num: string, unit: string) => {
    const amount = formatAmount(Number(num.replace(',', '.')) * scale);
    const forms = NOTE_COUNT_UNITS.find((f) => f.includes(unit.toLowerCase()));
    if (!forms) return `${before}${amount} ${unit}`;
    const value = Number(amount.replace(',', '.'));
    const word = Number.isInteger(value) ? pluralRu(value, ...forms) : forms[1];
    return `${before}${amount} ${word}`;
  });
}

/** Количество для списка покупок: «400 г», «1 шт», «по вкусу» */
export function formatIngredientAmount(
  ing: { qty?: number; unit?: string; note?: string },
  scale = 1,
): string {
  if (ing.qty === undefined) return scaleNote(ing.note ?? '', scale);
  return [formatAmount(ing.qty * scale), ing.unit].filter(Boolean).join(' ');
}

/** Число с разделителем тысяч: 2000 → «2 000» */
export function formatNumber(n: number): string {
  return n.toLocaleString('ru-RU');
}

/** Русская плюрализация: pluralRu(3, 'рецепт', 'рецепта', 'рецептов') → «рецепта» */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 > 20)) return few;
  return many;
}

/**
 * Сколько дней осталось до даты «YYYY-MM-DD» (локальная таймзона).
 * 0 = истекает сегодня, −1 = уже просрочено. Некорректная дата → null.
 */
export function daysLeft(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target.getTime() - start.getTime()) / 86_400_000);
}

/** ISO-дата «YYYY-MM-DD» через n дней от сегодня (локальная таймзона) */
export function isoInDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Версия статики фото блюд. Увеличиваем при перегенерации фото —
 * меняющийся ?v= сбрасывает HTTP-кэш телефонов, иначе браузер показывает старьё.
 */
export const DISH_IMG_V = 5;

/**
 * Путь к фото блюда с кэш-бастингом и учётом базы Vite.
 * С 2026-12-02 отдаём WebP (make-webp.mjs в prebuild, ~в 3 раза легче jpg):
 * '/dishes/x.jpg' → '/dishes/x.webp?v=5'. Фолбэк на jpg — в DishImage (onError).
 */
export function dishImgUrl(src: string): string {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  const clean = (src.startsWith('/') ? src.slice(1) : src).replace(/\.(jpe?g|png)$/i, '.webp');
  return `${base}${clean}?v=${DISH_IMG_V}`;
}

/** Фолбэк-URL исходного jpg, если webp не нашёлся */
export function dishImgJpgUrl(src: string): string {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  const clean = src.startsWith('/') ? src.slice(1) : src;
  return `${base}${clean}?v=${DISH_IMG_V}`;
}
