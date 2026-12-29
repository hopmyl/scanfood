/**
 * Недельный лимит скана чека: Лайт 1, PRO 5, Семья 25 — отдельно от сканов продуктов.
 * Счётчик ведёт сервер (api/scan.ts, таблица receipt_usage). Здесь только
 * запоминаем его последний ответ, чтобы показать остаток после перезагрузки.
 */

export const LITE_RECEIPT_SCANS_PER_WEEK = 1;

const KEY_PREFIX = 'sr_receipt_quota:';

/** Понедельник текущей недели по Москве (UTC+3, без DST) — YYYY-MM-DD. */
export function mskWeekStart(now: Date = new Date()): string {
  const msk = new Date(now.getTime() + 3 * 3600_000);
  const dow = (msk.getUTCDay() + 6) % 7;
  const monday = new Date(msk.getTime() - dow * 86400_000);
  return monday.toISOString().slice(0, 10);
}

interface ReceiptWeekState {
  week: string;
  used: number;
}

function readState(userId: string): ReceiptWeekState {
  const week = mskWeekStart();
  try {
    const raw = localStorage.getItem(KEY_PREFIX + userId);
    if (!raw) return { week, used: 0 };
    const parsed = JSON.parse(raw) as Partial<ReceiptWeekState>;
    if (parsed.week !== week) return { week, used: 0 };
    const used = typeof parsed.used === 'number' && parsed.used > 0 ? parsed.used : 0;
    return { week, used };
  } catch {
    return { week, used: 0 };
  }
}

export function receiptScansUsed(userId: string): number {
  return readState(userId).used;
}

export function rememberReceiptUsage(userId: string, used: number): void {
  try {
    localStorage.setItem(KEY_PREFIX + userId, JSON.stringify({ week: mskWeekStart(), used }));
  } catch {
    /* приватный режим — лимит всё равно проверит сервер */
  }
}
