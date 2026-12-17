/**
 * Скан чека для тарифа Лайт: 1 раз в неделю, окно как у скана продуктов
 * (понедельник 00:00 МСК). Раньше чек был только в PRO, без недельного
 * лимита Лайта. Живое распознавание чека ещё не включено, поэтому счётчик
 * держим на устройстве: демо-чек сервер не вызывает.
 */

export const LITE_RECEIPT_SCANS_PER_WEEK = 1;

const KEY_PREFIX = 'sr_receipt_week:';

/** Метка начала текущей недели: понедельник 00:00 Europe/Moscow */
export function mskWeekStart(now: Date = new Date()): string {
  const msk = new Date(now.getTime() + 3 * 3600_000);
  const daysSinceMonday = (msk.getUTCDay() + 6) % 7;
  const mondayWall = Date.UTC(
    msk.getUTCFullYear(),
    msk.getUTCMonth(),
    msk.getUTCDate() - daysSinceMonday,
  );
  return new Date(mondayWall).toISOString().slice(0, 10);
}

function storageKey(userId: string): string {
  return KEY_PREFIX + userId;
}

/** Сколько сканов чека Лайт уже использовал на этой неделе */
export function receiptScansUsed(userId: string): number {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { week?: unknown; used?: unknown };
    if (parsed.week !== mskWeekStart()) return 0;
    return typeof parsed.used === 'number' && parsed.used > 0 ? Math.floor(parsed.used) : 0;
  } catch {
    return 0;
  }
}

export function receiptScansLeft(userId: string): number {
  return Math.max(0, LITE_RECEIPT_SCANS_PER_WEEK - receiptScansUsed(userId));
}

/** Списать один скан чека Лайта. false — лимит этой недели уже исчерпан. */
export function consumeReceiptScan(userId: string): boolean {
  const used = receiptScansUsed(userId);
  if (used >= LITE_RECEIPT_SCANS_PER_WEEK) return false;
  try {
    localStorage.setItem(
      storageKey(userId),
      JSON.stringify({ week: mskWeekStart(), used: used + 1 }),
    );
    return true;
  } catch {
    return false;
  }
}
