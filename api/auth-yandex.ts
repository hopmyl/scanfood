/**
 * Vercel serverless function: GET /api/auth-yandex — вход через Яндекс ID.
 *
 * ОДИН обработчик на два публичных URL: лимит Hobby-плана Vercel — не больше
 * 12 Serverless Functions, а в api/ стало 14 (запрошено владельцем
 * 2026-12-07). Оба старых адреса работают через rewrites в vercel.json:
 *   /api/auth-yandex-start    → /api/auth-yandex?route=start
 *   /api/auth-yandex-callback → /api/auth-yandex?route=callback
 * redirect_uri в приложении oauth.yandex.ru менять НЕ нужно: Яндекс по-
 * прежнему возвращает пользователя на /api/auth-yandex-callback.
 *
 *   route=start → 302 на oauth.yandex.ru/authorize с CSRF-меткой state
 *     (state = ts.rand.HMAC(secret, 'yandex-oauth:ts:rand'), см.
 *     server/oauth-core.ts). БД не трогает: только подпись и редирект.
 *   route=callback → возврат с Яндекса (?code&state): проверка state →
 *     обмен code на access_token → профиль (login.yandex.ru/info) →
 *     находим/создаём пользователя (без пароля, провайдер 'yandex', пробный
 *     ПРО 7 дней как при обычной регистрации) → одноразовый код (5 мин) в
 *     oauth_handshake → 302 на SITE_URL/auth/finish?code=… . Сам Bearer-токен
 *     в URL не попадает: фронт меняет код через /api/auth-exchange.
 *
 * Какой из двух URL пришёл — detectRoute() (см. комментарий у функции):
 * переписанный ?route=, оригинальный путь (req.url / x-vercel-rewrite),
 * fallback по ?code от Яндекса.
 *
 * Env Vercel:
 *   DATABASE_URL           — Postgres; нужен только колбэку (error=db_not_configured);
 *   SESSION_SECRET         — HMAC-секрет токенов и state;
 *   YANDEX_CLIENT_ID / YANDEX_CLIENT_SECRET — приложение oauth.yandex.ru;
 *   SITE_URL               — (опц.) сайт для возврата, по умолчанию scanrecipe.ru.
 *
 * ⚠️ Файл самодостаточный: никаких относительных импортов (урок
 * FUNCTION_INVOCATION_FAILED) — каноники server/auth-core.ts и
 * server/oauth-core.ts продублированы ниже между SYNC-маркерами; после правок
 *   node scripts/apply-sync.mjs && node scripts/check-api-sync.mjs.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import postgres from 'postgres';

//<SYNC:auth-core>
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
export type Plan = 'lite' | 'pro' | 'family';

/** Недельные лимиты сканов НА АККАУНТ (финальные тарифы, согласованы 2026-12-01) */
export const PLAN_SCANS_PER_WEEK: Record<Plan, number> = {
  lite: 1, // Лайт 0₽
  pro: 5, // PRO 399₽/мес или 3490₽/год
  family: 25, // Семья 1490₽/мес или 12900₽/год
};

export const PLAN_LABELS_RU: Record<Plan, string> = {
  lite: 'Лайт',
  pro: 'PRO',
  family: 'Семья',
};

/** Приводим что угодно к валидному тарифу (дефолт — Лайт) */
export function normalizePlan(v: unknown): Plan {
  return v === 'pro' || v === 'family' ? v : 'lite';
}

/** Эффективный лимит: персональный оверрайд админа побеждает тариф */
export function effectiveQuota(plan: Plan, quotaOverride: number | null): number {
  if (typeof quotaOverride === 'number' && Number.isFinite(quotaOverride) && quotaOverride >= 0) {
    return Math.floor(quotaOverride);
  }
  return PLAN_SCANS_PER_WEEK[plan];
}

/* ==================== Недельное окно (Пн 00:00 МСК) ==================== */

/**
 * Метка начала текущей недели: понедельник 00:00 Europe/Moscow (UTC+3, без DST).
 * Возвращаем 'YYYY-MM-DD' — так строка в scan_usage сама «пересоздаётся» каждую
 * неделю: новая неделя = новая строка, счётчик обнуляется без крон-джобов.
 */
export function mskWeekStart(now: Date = new Date()): string {
  const msk = new Date(now.getTime() + 3 * 3600_000); // UTC-поля = стена МСК
  const daysSinceMonday = (msk.getUTCDay() + 6) % 7; // 0 для понедельника
  const mondayWall = Date.UTC(
    msk.getUTCFullYear(),
    msk.getUTCMonth(),
    msk.getUTCDate() - daysSinceMonday,
  );
  return new Date(mondayWall).toISOString().slice(0, 10); // метка MSK-даты понедельника
}

/** Мгновение следующего понедельника МСК в ISO — для текста «обновится …» */
export function nextWeekResetIso(now: Date = new Date()): string {
  const msk = new Date(now.getTime() + 3 * 3600_000);
  const daysSinceMonday = (msk.getUTCDay() + 6) % 7;
  const nextMondayWall = Date.UTC(
    msk.getUTCFullYear(),
    msk.getUTCMonth(),
    msk.getUTCDate() - daysSinceMonday + 7,
  );
  return new Date(nextMondayWall - 3 * 3600_000).toISOString();
}

/* ==================== Пароли (scrypt из node:crypto) ==================== */

const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };

export function hashPassword(password: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex ?? randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTS).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password: string, saltHex: string, hashHex: string): boolean {
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, saltHex, SCRYPT_KEYLEN, SCRYPT_OPTS);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/* ==================== Bearer-токены (HMAC-SHA256, без состояния) ==================== */

const TOKEN_TTL_DAYS = 30;

/**
 * Токен = base64url({uid, exp}) + '.' + HMAC-SHA256(payload, secret).
 * Без состояния: серверу не нужна таблица сессий, выход — просто удалить токен
 * на клиенте (отзыв не нужен для этапа 1; компрометация лечится сменой SESSION_SECRET).
 */
export function signToken(uid: string, secret: string, now: Date = new Date()): string {
  const payload = Buffer.from(
    JSON.stringify({ uid, exp: Math.floor(now.getTime() / 1000) + TOKEN_TTL_DAYS * 86400 }),
    'utf8',
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** Возвращает uid или null (истёк, подделан, битый формат) */
export function verifyToken(token: string, secret: string, now: Date = new Date()): string | null {
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(payload).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let data: { uid?: unknown; exp?: unknown };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const uid = typeof data.uid === 'string' && data.uid.length >= 8 ? data.uid : null;
  const exp = typeof data.exp === 'number' ? data.exp : 0;
  if (!uid || exp * 1000 <= now.getTime()) return null;
  return uid;
}

/** Извлекает Bearer-токен из заголовка Authorization */
export function bearerFromHeader(header: string | undefined | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

/* ==================== Валидация входа ==================== */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Нормализованный email или null (приводим к нижнему регистру) */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 6 || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

/** Пароль: 8–100 символов, минимум одна буква и одна цифра */
export function validatePassword(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length < 8 || raw.length > 100) return null;
  if (!/[a-zA-Zа-яА-ЯёЁ]/.test(raw) || !/[0-9]/.test(raw)) return null;
  return raw;
}

/* ==================== Пробный ПРО (7 дней при регистрации) ==================== */

/**
 * Решение владельца 2026-12-02: при регистрации аккаунт на 7 дней получает
 * лимиты PRO — чтобы пользователь увидел все возможности до оформления
 * подписки (этап 2). После истечения аккаунт автоматически возвращается к
 * сохранённому тарифу (по умолчанию Лайт) — без кронов: факт пробного
 * вычисляется на лету из trial_ends_at при каждом запросе.
 * Защита от фарма пробных: не больше SIGNUPS_PER_IP_PER_DAY регистраций в
 * сутки с одного адреса (signup_log, этап 1.2).
 */
export const TRIAL_PLAN: Plan = 'pro';
export const TRIAL_DAYS = 7;

/** Момент окончания пробного периода для нового аккаунта (ISO) */
export function trialEndsIso(now: Date = new Date()): string {
  return new Date(now.getTime() + TRIAL_DAYS * 86400_000).toISOString();
}

/** Значение trial_ends_at из БД → Date или null (битая/чужая строка — null) */
export function trialDate(trialEndsAt: Date | string | null | undefined): Date | null {
  if (!trialEndsAt) return null;
  const t = trialEndsAt instanceof Date ? trialEndsAt : new Date(trialEndsAt);
  return Number.isNaN(t.getTime()) ? null : t;
}

/** Активен ли пробный период в момент now */
export function trialActive(
  trialEndsAt: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  const t = trialDate(trialEndsAt);
  return t !== null && t.getTime() > now.getTime();
}

/**
 * Эффективный тариф: активный пробный поднимает Лайт до PRO.
 * Платные PRO/Семья пробный не «трогает»: не понижает и не продлевает.
 */
export function effectivePlan(
  basePlan: Plan,
  trialEndsAt: Date | string | null | undefined,
  now: Date = new Date(),
): Plan {
  if (basePlan !== 'lite') return basePlan;
  return trialActive(trialEndsAt, now) ? TRIAL_PLAN : basePlan;
}

/* ==================== Оплата подписки (этап 2, ЮKassa) ==================== */

export type PayProduct = 'pro_month' | 'pro_year' | 'family_month' | 'family_year';

export interface PayProductInfo {
  /** Какой тариф включается после оплаты */
  plan: Plan;
  /** На сколько месяцев продлевается paid_until */
  months: number;
  /** Цена в копейках (amount.value = (amountKop / 100).toFixed(2)) */
  amountKop: number;
  titleRu: string;
  /** Описание платежа и позиция чека (до 128 символов) */
  description: string;
}

/**
 * Продукты подписки. Суммы совпадают с Офертой и ProScreen (запуск):
 * PRO 399 ₽/мес или 3 490 ₽/год; PRO Семья 1 490 ₽/мес или 12 900 ₽/год.
 * Лимиты сканов без изменений: PRO 5/нед, Семья 25/нед на аккаунт.
 */
export const PAY_PRODUCTS: Record<PayProduct, PayProductInfo> = {
  pro_month: {
    plan: 'pro',
    months: 1,
    amountKop: 39900,
    titleRu: 'PRO Месяц',
    description: 'СканРецепт PRO — подписка на 1 месяц',
  },
  pro_year: {
    plan: 'pro',
    months: 12,
    amountKop: 349000,
    titleRu: 'PRO Год',
    description: 'СканРецепт PRO — подписка на 1 год',
  },
  family_month: {
    plan: 'family',
    months: 1,
    amountKop: 149000,
    titleRu: 'PRO Семья',
    description: 'СканРецепт PRO Семья — подписка на 1 месяц',
  },
  family_year: {
    plan: 'family',
    months: 12,
    amountKop: 1290000,
    titleRu: 'PRO Семья (год)',
    description: 'СканРецепт PRO Семья — подписка на 1 год',
  },
};

/** Валидный продукт или null (чужой/битый) */
export function normalizeProduct(v: unknown): PayProduct | null {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(PAY_PRODUCTS, v)
    ? (v as PayProduct)
    : null;
}

/**
 * Активен ли ПЛАТНЫЙ тариф с учётом срока оплаты (users.paid_until):
 * Лайт всегда «активен»; PRO/Семья — пока paid_until в будущем.
 * Истёкшая/неоплаченная подписка → не активна → пользователь считается Лайтом,
 * а пробный период поднимет его до PRO (см. effectivePlan).
 */
export function paidPlanActive(
  plan: Plan,
  paidUntil: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (plan === 'lite') return true;
  if (!paidUntil) return false;
  const t = paidUntil instanceof Date ? paidUntil : new Date(paidUntil);
  return !Number.isNaN(t.getTime()) && t.getTime() > now.getTime();
}

/**
 * paid_until после успешной оплаты: продлеваем от ТЕКУЩЕГО срока, если он ещё
 * активен (докупка до истечения), иначе от момента оплаты. Оферта v2: срок
 * подписки — 30/365 дней с момента оплаты.
 */
export function paidUntilAfter(
  product: PayProduct,
  currentPaidUntil: Date | string | null | undefined,
  now: Date = new Date(),
): Date {
  let base = now;
  if (currentPaidUntil) {
    const t = currentPaidUntil instanceof Date ? currentPaidUntil : new Date(currentPaidUntil);
    if (!Number.isNaN(t.getTime()) && t.getTime() > now.getTime()) base = t;
  }
  const d = new Date(base.getTime());
  d.setUTCMonth(d.getUTCMonth() + PAY_PRODUCTS[product].months);
  return d;
}

/* ==================== Гость, всплески и фарм пробных (этап 1.2) ==================== */

/**
 * Дыра, закрытая 2026-12-02: анонимный /api/scan не лимитировался вообще —
 * без регистрации доступ был лучше платного ПРО. Теперь у гостя — демо-квота
 * ANON_SCANS_PER_WEEK сканов в неделю по хешу IP (anon_usage, окно как у
 * тарифов — Пн 00:00 МСК). Дальше — регистрация: неделя PRO бесплатно.
 *
 * Решение владельца 2026-12-02: гость получает РОВНО 1 скан в неделю
 * (тариф «Гость» в UI) — этого хватает, чтобы попробовать сканер, но
 * фармить бессмысленно. Всё остальное — регистрация (неделя PRO) или подписка.
 */
export const ANON_SCANS_PER_WEEK = 1;

/** Регистраций на один IP в сутки (signup_log) — ломает фарм пробных ПРО */
export const SIGNUPS_PER_IP_PER_DAY = 3;

/** Всплеск сканов с одного IP: защита ИИ-ключа от серийных прожигов */
export const SCAN_BURST = { max: 8, windowMs: 5 * 60_000 } as const;

/** Всплеск попыток входа/регистрации с одного IP (брутфорс паролей) */
export const AUTH_BURST = { max: 10, windowMs: 5 * 60_000 } as const;

/** Попыток неверного пароля админа с одного IP за окно (счётчик в БД) */
export const ADMIN_BURST = { max: 5, windowMs: 15 * 60_000 } as const;

/* ==================== Семейный доступ (личный кабинет) ==================== */

/**
 * Личный кабинет (решение владельца 2026-12-03): тариф PRO Семья даёт право
 * пригласить до FAMILY_MAX_MEMBERS членов семьи (владелец + 4 участника =
 * «до 5 устройств» в Оферте). Приглашение — одноразовый код, участник вводит
 * его в своём профиле. Код живёт INVITE_TTL_DAYS дней. В лимиты сканов
 * участников семья включается при запуске оплат (этап 2, ЮKassa) — scan.ts
 * будет считать эффективный тариф по семье; сама модель готова уже сейчас.
 */
export const FAMILY_MAX_MEMBERS = 4;
export const INVITE_TTL_DAYS = 7;

/** Блокировка аккаунта после серии неверных паролей (брутфорс одного email):
 *  после LOGIN_MAX_FAILED неудач подряд вход закрыт на LOGIN_LOCK_MINUTES минут */
export const LOGIN_MAX_FAILED = 8;
export const LOGIN_LOCK_MINUTES = 15;

/**
 * IP клиента из заголовков прокси (Vercel): первый hop x-forwarded-for,
 * запасной x-real-ip, иначе 'unknown'. Сырой IP наружу не сохраняется —
 * только HMAC-хеш (см. hashIp).
 */
export function clientIp(headers: {
  'x-forwarded-for'?: string | string[] | undefined;
  'x-real-ip'?: string | string[] | undefined;
  [k: string]: string | string[] | undefined;
}): string {
  const xff = headers['x-forwarded-for'];
  const first = Array.isArray(xff) ? xff[0] : xff;
  if (typeof first === 'string' && first.trim()) {
    return first.split(',')[0].trim().slice(0, 64);
  }
  const real = headers['x-real-ip'];
  const r = Array.isArray(real) ? real[0] : real;
  if (typeof r === 'string' && r.trim()) return r.trim().slice(0, 64);
  return 'unknown';
}

/** Стабильный анонимный хеш IP: HMAC-SHA256(secret, ip), 32 hex-символа.
 *  Секрет нужен тот же, что и для токенов (SESSION_SECRET); сырые IP в БД
 *  не хранятся. Смена секрета обнуляет счётчики гостей — это допустимо. */
export function hashIp(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(ip).digest('hex').slice(0, 32);
}

/* Всплесковый лимитер (в памяти инстанса, скользящее окно). Serverless-инстансы
 * эфемерны: это ВТОРОЙ рубеж (грубая отсечка всплесков), точный учёт квот — в БД. */
const rateBuckets = new Map<string, number[]>();

/** true — лимит превышен, запрос надо отклонить */
export function rateLimited(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const fresh = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (fresh.length >= max) {
    rateBuckets.set(key, fresh);
    return true;
  }
  fresh.push(now);
  rateBuckets.set(key, fresh);
  if (rateBuckets.size > 10_000) {
    for (const [k, v] of rateBuckets) {
      if (now - v[v.length - 1] >= windowMs) rateBuckets.delete(k);
    }
  }
  return false;
}

/* ==================== Ответ квоты для клиента ==================== */

/** Состояние пробного периода для UI (trial_ends_at задан в БД) */
export interface TrialInfo {
  active: boolean;
  /** ISO-мгновение окончания */
  endsAt: string;
  /** Целых дней до конца (округление вверх), 0 в последний день */
  daysLeft: number;
}

export interface QuotaInfo {
  /** ЭФФЕКТИВНЫЙ тариф (в пробный период PRO вместо Лайт) */
  plan: Plan;
  planLabel: string;
  /** Тариф, записанный в БД (то, что подключит админ/оплата) */
  basePlan: Plan;
  limit: number;
  used: number;
  left: number;
  resetsAt: string;
  /** null — пробных не было (trial_ends_at пуст); после окончания active=false */
  trial: TrialInfo | null;
  /** ISO конца платной подписки (users.paid_until) или null — у Лайта/истёкших */
  paidUntil: string | null;
}

export function quotaInfo(
  basePlan: Plan,
  quotaOverride: number | null,
  used: number,
  trialEndsAt: Date | string | null | undefined,
  now: Date = new Date(),
  paidUntil: Date | string | null | undefined = null,
): QuotaInfo {
  const plan = effectivePlan(basePlan, trialEndsAt, now);
  const limit = effectiveQuota(plan, quotaOverride);
  const t = trialDate(trialEndsAt);
  const pu = paidUntil instanceof Date ? paidUntil : paidUntil ? new Date(paidUntil) : null;
  return {
    plan,
    planLabel: PLAN_LABELS_RU[plan],
    basePlan,
    limit,
    used,
    left: Math.max(0, limit - used),
    resetsAt: nextWeekResetIso(now),
    paidUntil: pu && !Number.isNaN(pu.getTime()) ? pu.toISOString() : null,
    trial:
      t === null
        ? null
        : {
            active: t.getTime() > now.getTime(),
            endsAt: t.toISOString(),
            daysLeft: Math.max(0, Math.ceil((t.getTime() - now.getTime()) / 86400_000)),
          },
  };
}

/** SQL создания таблиц (идемпотентно; используется db/schema.sql и db-setup) */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  password_salt text NOT NULL,
  plan          text NOT NULL DEFAULT 'lite'
                CHECK (plan IN ('lite', 'pro', 'family')),
  quota_override integer,
  is_blocked    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  plan_updated_at timestamptz NOT NULL DEFAULT now(),
  trial_ends_at timestamptz
);

-- Миграции существующих баз (идемпотентно): пробный ПРО (этап 1.1)
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

CREATE TABLE IF NOT EXISTS scan_usage (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  count      integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, week_start)
);

CREATE TABLE IF NOT EXISTS admin_log (
  id         bigserial PRIMARY KEY,
  action     text NOT NULL,
  target     uuid,
  detail     jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Гостевая демо-квота и антифарм регистраций (этап 1.2)
CREATE TABLE IF NOT EXISTS anon_usage (
  ip_hash    text NOT NULL,
  week_start date NOT NULL,
  count      integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ip_hash, week_start)
);

CREATE TABLE IF NOT EXISTS signup_log (
  id         bigserial PRIMARY KEY,
  ip_hash    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS signup_log_ip_time_idx ON signup_log (ip_hash, created_at);

-- Блокировка аккаунта после серии неверных паролей (вход закрыт на время).
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_count integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_until timestamptz;

-- Счётчик неверных паролей админки по IP (в БД — надёжен на serverless,
-- где in-memory лимитеры размазаны по инстансам).
CREATE TABLE IF NOT EXISTS admin_guard (
  ip_hash text PRIMARY KEY,
  failed  integer NOT NULL DEFAULT 0,
  last_at timestamptz NOT NULL DEFAULT now()
);

-- OAuth-вход (Яндекс, этап 2): одноразовый код обмена на Bearer-токен —
-- долгоживущий токен не светится в URL/истории браузера. Код живёт 5 минут,
-- забирается атомарным DELETE (повторно использовать нельзя).
CREATE TABLE IF NOT EXISTS oauth_handshake (
  code       text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes'
);

-- Способ создания аккаунта: 'email' (пароль) или 'yandex' (OAuth).
-- Аккаунт по email, впервые вошедший через Яндекс, остаётся 'email' —
-- это привязка, а не новый аккаунт.
ALTER TABLE users ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'email';

-- Личный кабинет (этап 3): настройки уведомлений (какие письма разрешены).
ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_settings jsonb;

-- Семья: владелец подписки PRO Семья. owner_id UNIQUE — не больше одной
-- семьи у владельца (создаётся автоматически при первом обращении).
CREATE TABLE IF NOT EXISTS family (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Участники семьи: только приглашённые; владелец учитывается через
-- family.owner_id. user_id UNIQUE — человек не может состоять в двух семьях.
CREATE TABLE IF NOT EXISTS family_members (
  family_id  uuid NOT NULL REFERENCES family(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  joined_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (family_id, user_id)
);

-- Приглашения: одноразовый код, живёт INVITE_TTL_DAYS дней; вступивший
-- фиксируется в used_by (повторно код не работает).
CREATE TABLE IF NOT EXISTS family_invites (
  code       text PRIMARY KEY,
  family_id  uuid NOT NULL REFERENCES family(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  used_by    uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS family_invites_family_idx ON family_invites (family_id, created_at);

-- Оплата (этап 2, ЮKassa): срок действия платного тарифа. plan='lite' или
-- paid_until пуст → платного доступа нет (см. paidPlanActive).
ALTER TABLE users ADD COLUMN IF NOT EXISTS paid_until timestamptz;

-- Платежи: одна строка на платёж ЮKassa (yk_id UNIQUE — идемпотентность
-- уведомлений). amount в копейках. Статус: pending → paid | canceled.
CREATE TABLE IF NOT EXISTS payments (
  id         bigserial PRIMARY KEY,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  yk_id      text UNIQUE,
  product    text NOT NULL,
  amount     integer NOT NULL,
  status     text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payments_user_idx ON payments (user_id, created_at);

-- Этап 4 «Синхронизация дневника» (api/diary.ts): записи дневника калорий и
-- планера по аккаунту. Синхронизация снапшотами: клиент шлёт ПОЛНЫЙ текущий
-- список (POST) и забирает целиком (GET); слияние — на клиенте по entry.id.
CREATE TABLE IF NOT EXISTS diary_entries (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id   text NOT NULL,
  date       text NOT NULL,            -- 'YYYY-MM-DD', локальная дата пользователя
  meal       text NOT NULL,            -- breakfast | lunch | dinner | snack
  kind       text NOT NULL,            -- eaten | planned
  dish_id    text,
  name       text NOT NULL,
  kcal       integer NOT NULL DEFAULT 0,
  p          real,
  f          real,
  c          real,
  client_ts  bigint,                   -- метка изменения с клиента (мс) — ключ слияния
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, entry_id)
);

CREATE INDEX IF NOT EXISTS diary_entries_user_date_idx ON diary_entries (user_id, date);

-- Дневная цель калорий — часть дневника, синхронизируется вместе с ним.
ALTER TABLE users ADD COLUMN IF NOT EXISTS kcal_target integer;
`;

/**
 * Самоподъём схемы: при первом обращении на тёплом инстансе выполняет
 * SCHEMA_SQL (идемпотентно — CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT
 * EXISTS). Лечит «свежую» базу без ручного db-setup: таблицы создаются сами
 * при первом запросе. Ошибка не кешируется — следующая попытка повторится.
 */
let schemaPromise: Promise<unknown> | null = null;
export function ensureSchema(
  sql: { unsafe: (query: string) => Promise<unknown> },
): Promise<unknown> {
  if (!schemaPromise) {
    schemaPromise = sql.unsafe(SCHEMA_SQL).catch((err: unknown) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}
//</SYNC:auth-core>

//<SYNC:oauth-core>

/** SPA-роут на сайте, куда колбэк возвращает пользователя */
export const OAUTH_FINISH_PATH = '/auth/finish';

/** Свежесть CSRF-метки state: от клика «Войти» до возврата с Яндекса */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;

/** Время жизни одноразового кода oauth_handshake (минуты) */
export const HANDSHAKE_TTL_MINUTES = 5;

/**
 * CSRF-метка для OAuth: `ts36.rand.sig`, где sig = HMAC(secret, 'yandex-oauth:ts:rand').
 * state секретом не является — он про целостность и свежесть, не про анонимность.
 */
export function signOAuthState(secret: string, now: Date = new Date()): string {
  const ts = Math.floor(now.getTime() / 1000).toString(36);
  const rand = randomBytes(12).toString('base64url');
  const sig = createHmac('sha256', secret)
    .update(`yandex-oauth:${ts}:${rand}`)
    .digest('base64url');
  return `${ts}.${rand}.${sig}`;
}

/** true — метка подписана нами и не старше OAUTH_STATE_TTL_MS (часовой запас на сдвиг часов) */
export function verifyOAuthState(state: unknown, secret: string, now: Date = new Date()): boolean {
  if (typeof state !== 'string') return false;
  const parts = state.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
  const [ts, rand, sig] = parts;
  const t = Number.parseInt(ts, 36);
  if (!Number.isFinite(t)) return false;
  const age = Math.floor(now.getTime() / 1000) - t;
  if (age > OAUTH_STATE_TTL_MS / 1000 || age < -3600) return false;
  const expected = createHmac('sha256', secret)
    .update(`yandex-oauth:${ts}:${rand}`)
    .digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Ссылка на согласие Яндекс ID. redirect_uri должен совпадать с приложением
 * на oauth.yandex.ru ДО СИМВОЛА — иначе Яндекса ответит ошибкой.
 */
export function buildAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
  });
  return `https://oauth.yandex.ru/authorize?${q.toString()}`;
}

/** Одноразовый код обмена (256 бит случайности) */
export function newHandshakeCode(): string {
  return randomBytes(32).toString('base64url');
}

export interface YandexProfile {
  /** login/id аккаунта Яндекса (для журналов; в БД не пишем) */
  login: string;
  /** email аккаунта — ключ пользователя СканРецепт */
  email: string;
  /** Отображаемое имя (в UI не используется на этапе 2, резервируем) */
  displayName: string | null;
}

/**
 * Ответ login.yandex.ru/info → профиль | null. Без email вход невозможен
 * (email — ключ аккаунта), это отдельная ошибка no_email на фронтенде.
 */
export function parseYandexProfile(info: unknown): YandexProfile | null {
  if (!info || typeof info !== 'object') return null;
  const o = info as {
    login?: unknown;
    id?: unknown;
    default_email?: unknown;
    emails?: unknown;
    display_name?: unknown;
  };
  const login =
    typeof o.login === 'string' && o.login
      ? o.login
      : typeof o.id === 'string' && o.id
        ? o.id
        : null;
  if (!login) return null;
  let email: string | null = null;
  if (typeof o.default_email === 'string' && o.default_email.includes('@')) {
    email = o.default_email.trim().toLowerCase();
  }
  if (!email && Array.isArray(o.emails)) {
    const first = o.emails.find((e): e is string => typeof e === 'string' && e.includes('@'));
    if (first) email = first.trim().toLowerCase();
  }
  if (!email) return null;
  return {
    login,
    email,
    displayName: typeof o.display_name === 'string' && o.display_name ? o.display_name : null,
  };
}

/** URL возврата на сайт: /auth/finish?code=… или /auth/finish?error=… */
export function finishRedirect(
  siteUrl: string,
  params: { code?: string; error?: string },
): string {
  const base = siteUrl.replace(/\/+$/, '');
  const q = new URLSearchParams();
  if (params.code) q.set('code', params.code);
  if (params.error) q.set('error', params.error);
  const qs = q.toString();
  return `${base}${OAUTH_FINISH_PATH}${qs ? `?${qs}` : ''}`;
}
//</SYNC:oauth-core>

/* ==================== Собственно колбэк ==================== */

interface UserRow {
  id: string;
  email: string;
  plan: string;
  quota_override: number | null;
  is_blocked: boolean;
  trial_ends_at: string | Date | null;
  provider?: string;
}

function siteUrl(): string {
  return (process.env.SITE_URL ?? '').trim().replace(/\/+$/, '') || 'https://scanrecipe.ru';
}

/** redirect_uri из фактического хоста запроса — совпадает с start (Vercel: x-forwarded-host) */
function callbackUri(req: IncomingMessage): string {
  const h = req.headers;
  const host = (Array.isArray(h['x-forwarded-host']) ? h['x-forwarded-host'][0] : h['x-forwarded-host'])
    ?? (Array.isArray(h.host) ? h.host[0] : h.host)
    ?? 'api.scanrecipe.ru';
  const proto = (Array.isArray(h['x-forwarded-proto']) ? h['x-forwarded-proto'][0] : h['x-forwarded-proto']) ?? 'https';
  return `${proto}://${String(host).slice(0, 100)}/api/auth-yandex-callback`;
}

/** Подключение на вызов (serverless: max 1, короткий idle) — как в api/auth.ts */
function db(): postgres.Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^(postgres|postgresql):\/\//.test(url)) return null;
  return postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function callbackHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const redirectTo = (params: { code?: string; error?: string }) => {
    res.statusCode = 302;
    res.setHeader('Location', finishRedirect(siteUrl(), params));
    res.setHeader('Cache-Control', 'no-store');
    res.end();
  };

  const clientId = (process.env.YANDEX_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.YANDEX_CLIENT_SECRET ?? '').trim();
  const secret = (process.env.SESSION_SECRET ?? '').trim();
  const sql = db();
  if (!sql) return redirectTo({ error: 'db_not_configured' });
  if (!clientId || !clientSecret || !secret || secret.length < 32) {
    return redirectTo({ error: 'oauth_not_configured' });
  }
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }

  const url = new URL(req.url ?? '/', 'https://localhost');
  const yaError = url.searchParams.get('error');
  if (yaError) {
    // Пользователь отказался в согласии или Яндекс вернул ошибку
    return redirectTo({ error: yaError === 'access_denied' ? 'cancelled' : 'yandex_error' });
  }
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !verifyOAuthState(state, secret)) return redirectTo({ error: 'bad_state' });

  try {
    await ensureSchema(sql);

    /* --- 1. Обмен authorization_code на access_token (RFC 6749 §4.1.3) --- */
    const tokenRes = await fetch('https://oauth.yandex.ru/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUri(req),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const tokenJson = (await tokenRes.json().catch(() => ({}))) as { access_token?: unknown };
    const accessToken = typeof tokenJson.access_token === 'string' ? tokenJson.access_token : null;
    if (!accessToken) {
      console.error('[auth-yandex] token exchange failed:', tokenRes.status);
      return redirectTo({ error: 'yandex_error' });
    }

    /* --- 2. Профиль: email аккаунта Яндекса --- */
    const infoRes = await fetch('https://login.yandex.ru/info?format=json', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    const profile = parseYandexProfile(await infoRes.json().catch(() => null));
    if (!profile) return redirectTo({ error: 'no_email' });

    /* --- 3. Пользователь: по email (аккаунт по паролю с тем же email — тот же вход) --- */
    const rows = await sql`
      SELECT id, email, plan, quota_override, is_blocked, trial_ends_at
      FROM users WHERE email = ${profile.email} LIMIT 1`;
    let u = rows[0] as UserRow | undefined;
    if (u && u.is_blocked) return redirectTo({ error: 'blocked' });

    if (!u) {
      // Новый аккаунт: тот же антифарм, что при регистрации по email
      const ipHash = hashIp(clientIp(req.headers), secret);
      const dayAgoIso = new Date(Date.now() - 24 * 3600_000).toISOString();
      const signedRows = await sql`
        SELECT count(*) AS n FROM signup_log
        WHERE ip_hash = ${ipHash} AND created_at > ${dayAgoIso}`;
      const signed = Number((signedRows[0] as { n: string | number } | undefined)?.n ?? 0);
      if (signed >= SIGNUPS_PER_IP_PER_DAY) return redirectTo({ error: 'signup_limit' });

      // Пароль, который никто не знает (вход по паролю невозможен, email — ключ)
      const { salt, hash } = hashPassword(randomBytes(24).toString('base64url'));
      const inserted = await sql`
        INSERT INTO users (email, password_hash, password_salt, trial_ends_at, provider)
        VALUES (${profile.email}, ${hash}, ${salt}, ${trialEndsIso()}, 'yandex')
        RETURNING id, email, plan, quota_override, is_blocked, trial_ends_at`;
      u = inserted[0] as UserRow;
      await sql`INSERT INTO signup_log (ip_hash) VALUES (${ipHash})`.catch((e: unknown) => {
        console.error('[auth-yandex] signup_log insert failed:', errMsg(e));
      });
    }

    /* --- 4. Одноразовый код обмена (фронт заберёт его через /api/auth-exchange) --- */
    const handshake = newHandshakeCode();
    await sql`INSERT INTO oauth_handshake (code, user_id) VALUES (${handshake}, ${u.id})`;
    // Уборка протухших кодов (best effort, раз в проход)
    await sql`DELETE FROM oauth_handshake WHERE expires_at < now() - interval '1 day'`.catch(
      (e: unknown) => console.error('[auth-yandex] handshake cleanup failed:', errMsg(e)),
    );

    return redirectTo({ code: handshake });
  } catch (err) {
    console.error('[auth-yandex-callback] failed:', errMsg(err).slice(0, 300));
    return redirectTo({ error: 'exchange_failed' });
  } finally {
    sql.end();
  }
}

/* ==================== Старт: 302 на oauth.yandex.ru/authorize ==================== */

async function startHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const finish = (error: string) => {
    res.statusCode = 302;
    res.setHeader('Location', finishRedirect(siteUrl(), { error }));
    res.setHeader('Cache-Control', 'no-store');
    res.end();
  };

  const clientId = (process.env.YANDEX_CLIENT_ID ?? '').trim();
  const secret = (process.env.SESSION_SECRET ?? '').trim();
  if (!clientId || !secret || secret.length < 32) return finish('oauth_not_configured');
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }

  res.statusCode = 302;
  res.setHeader(
    'Location',
    buildAuthorizeUrl(clientId, callbackUri(req), signOAuthState(secret)),
  );
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

/* ==================== Диспетчер: start или callback ==================== */

/**
 * Лимит Hobby-плана Vercel — 12 функций (запрошено владельцем 2026-12-07):
 * два публичных URL ведут в один обработчик. Детект — от самого надёжного
 * признака к дешёвому fallback:
 *   1) путь в req.url (часть слоёв Vercel отдаёт функции оригинальный путь);
 *   2) ?route=start|callback — так их переписывают rewrites в vercel.json;
 *   3) заголовок x-vercel-rewrite (оригинальный путь при internal rewrite);
 *   4) ?code в запросе — так отвечает только Яндекс (это колбэк);
 *   5) ничего из перечисленного — считаем стартом (безопасный редирект).
 */
function detectRoute(req: IncomingMessage): 'start' | 'callback' {
  const url = new URL(req.url ?? '/', 'https://localhost');
  if (url.pathname.endsWith('/api/auth-yandex-start')) return 'start';
  if (url.pathname.endsWith('/api/auth-yandex-callback')) return 'callback';

  const route = url.searchParams.get('route');
  if (route === 'start' || route === 'callback') return route;

  const orig = req.headers['x-vercel-rewrite'];
  const origStr = Array.isArray(orig) ? orig[0] : orig;
  if (typeof origStr === 'string') {
    if (origStr.includes('auth-yandex-start')) return 'start';
    if (origStr.includes('auth-yandex-callback')) return 'callback';
  }

  if (url.searchParams.has('code')) return 'callback';
  return 'start';
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (detectRoute(req) === 'start') return startHandler(req, res);
  return callbackHandler(req, res);
}
