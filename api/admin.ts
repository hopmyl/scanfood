/**
 * Vercel serverless function: /api/admin (+ alias /admin через vercel.json
 * rewrite) — панель администратора СканРецепт, этап 1.
 *
 * GET  /admin          → статическая HTML-панель (не ждёт serverless-функцию)
 * GET  /api/admin      → та же HTML-панель из этой функции
 * POST /api/admin      → { action, … } + заголовок x-admin-password
 *   action: 'list'            → { users: [{id, email, plan, used, limit, trial,
 *                                last_paid_amount_kop, last_paid_at, …}] }
 *                                last_paid_* — последний успешный платёж
 *                                (payments.status = 'paid'); ручная смена
 *                                тарифа сюда не попадает.
 *   action: 'set_plan'        → { user_id, plan: 'lite'|'pro'|'family' }
 *   action: 'set_quota'       → { user_id, quota: number|null }  (персональный оверрайд)
 *   action: 'set_blocked'     → { user_id, blocked: boolean }
 *   action: 'set_trial'       → { user_id, days: number }   (пробный ПРО: days=0 — снять;
 *                                days>0 — до max(текущий конец, now)+days)
 *   action: 'openrouter_limits' → лимиты ключа OPENROUTER_API_KEY (GET /api/v1/key
 *                                и при возможности GET /api/v1/credits). Ключ в браузер не уходит.
 *
 * ⚠️ Файл самодостаточный (см. урок DEPLOY.md про FUNCTION_INVOCATION_FAILED).
 * Каноник логики — server/auth-core.ts, дублируется в SYNC-блоке ниже;
 * после правок запускай `node scripts/check-api-sync.mjs`.
 *
 * Env Vercel:
 *   DATABASE_URL    — Postgres (Vercel Postgres/Neon);
 *   ADMIN_PASSWORD  — пароль панели (>= 12 символов); не задаётся в коде и не
 *                     попадает в бандл сайта.
 *
 * Этап 1.2 (защита): перебор пароля — не больше ADMIN_BURST неверных попыток
 * за окно с одного IP (иначе 429 rate_limited вместо 401).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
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

type Req = IncomingMessage & { method?: string; body?: unknown };

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Постоянновременное сравнение пароля админа (через sha256 — длины не утекают) */
function adminPasswordOk(given: string | undefined): boolean {
  const expected = process.env.ADMIN_PASSWORD?.trim() ?? '';
  if (!expected || !given) return false;
  const a = createHash('sha256').update(expected).digest();
  const b = createHash('sha256').update(given).digest();
  return timingSafeEqual(a, b);
}

/** Как у остальных API: одно соединение на запрос, без сохранённого клиента. */
function db(): postgres.Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^(postgres|postgresql):\/\//.test(url)) return null;
  return postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function readBody(req: Req): { action?: unknown; user_id?: unknown; plan?: unknown; quota?: unknown; blocked?: unknown; days?: unknown; months?: unknown } {
  if (typeof req.body === 'string') return JSON.parse(req.body) as { action?: unknown };
  return ((req.body ?? {}) as { action?: unknown });
}

async function noteFailedLogin(req: Req, sql: postgres.Sql): Promise<number | null> {
  const ipHash = hashIp(
    clientIp(req.headers),
    process.env.SESSION_SECRET?.trim() || 'scanrecipe-admin',
  );
  const winIso = new Date(Date.now() - ADMIN_BURST.windowMs).toISOString();
  const g = await sql`
    INSERT INTO admin_guard (ip_hash, failed, last_at)
    VALUES (${ipHash}, 1, now())
    ON CONFLICT (ip_hash) DO UPDATE SET
      failed = CASE WHEN admin_guard.last_at < ${winIso} THEN 1 ELSE admin_guard.failed + 1 END,
      last_at = now()
    RETURNING failed`;
  const failed = Number((g[0] as { failed: number } | undefined)?.failed ?? 1);
  return failed;
}

async function clearFailedLogin(req: Req, sql: postgres.Sql): Promise<void> {
  const ipHash = hashIp(
    clientIp(req.headers),
    process.env.SESSION_SECRET?.trim() || 'scanrecipe-admin',
  );
  await sql`DELETE FROM admin_guard WHERE ip_hash = ${ipHash}`;
}

function finiteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function nextUtcMidnightIso(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

/**
 * Лимиты ключа распознавания. Только GET, без вызова модели.
 * Ключ в ответ не попадает.
 */
async function readOpenRouterLimits(): Promise<Record<string, unknown>> {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) return { read: false, reason: 'key_missing' };

  const headers = { Authorization: `Bearer ${key}` };
  let keyStatus = 0;
  let keyJson: unknown = null;
  try {
    const keyRes = await fetch('https://openrouter.ai/api/v1/key', {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    keyStatus = keyRes.status;
    keyJson = await keyRes.json().catch(() => null);
  } catch {
    return { read: false, reason: 'key_unread' };
  }
  if (keyStatus !== 200 || !keyJson || typeof keyJson !== 'object') {
    return { read: false, reason: 'key_unread' };
  }
  const data = (keyJson as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return { read: false, reason: 'key_unread' };
  const row = data as Record<string, unknown>;
  const freeRaw =
    row.free_model_daily_requests && typeof row.free_model_daily_requests === 'object'
      ? (row.free_model_daily_requests as Record<string, unknown>)
      : null;
  const cap = finiteNumber(row.limit);

  let credits: Record<string, unknown> = { read: false, reason: 'unread' };
  try {
    const creditsRes = await fetch('https://openrouter.ai/api/v1/credits', {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (creditsRes.status === 403) {
      credits = { read: false, reason: 'management_key' };
    } else if (creditsRes.ok) {
      const creditsJson = (await creditsRes.json().catch(() => null)) as { data?: unknown } | null;
      const creditsData =
        creditsJson?.data && typeof creditsJson.data === 'object'
          ? (creditsJson.data as Record<string, unknown>)
          : null;
      const total = creditsData ? finiteNumber(creditsData.total_credits) : null;
      const spent = creditsData ? finiteNumber(creditsData.total_usage) : null;
      if (total !== null && spent !== null) {
        credits = { read: true, remaining: total - spent };
      }
    }
  } catch {
    credits = { read: false, reason: 'unread' };
  }

  return {
    read: true,
    free_used: freeRaw ? finiteNumber(freeRaw.used) : null,
    free_limit: freeRaw ? finiteNumber(freeRaw.limit) : null,
    free_remaining: freeRaw ? finiteNumber(freeRaw.remaining) : null,
    usage: finiteNumber(row.usage),
    cap_set: cap !== null,
    cap_remaining: cap !== null ? finiteNumber(row.limit_remaining) : null,
    day_resets_at: nextUtcMidnightIso(),
    credits,
  };
}

export function adminHtml(): string {
  const liteScans = PLAN_SCANS_PER_WEEK.lite;
  const proScans = PLAN_SCANS_PER_WEEK.pro;
  const familyScans = PLAN_SCANS_PER_WEEK.family;
  const guestScans = ANON_SCANS_PER_WEEK;
  const proMonth = PAY_PRODUCTS.pro_month.amountKop / 100;
  const proYear = PAY_PRODUCTS.pro_year.amountKop / 100;
  const familyMonth = PAY_PRODUCTS.family_month.amountKop / 100;
  const familyYear = PAY_PRODUCTS.family_year.amountKop / 100;
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Админка — СканРецепт</title>
<style>
  @font-face { font-family: Inter; font-style: normal; font-weight: 400; font-display: swap; src: url('/admin/fonts/inter-cyrillic-400-normal.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: Inter; font-style: normal; font-weight: 500; font-display: swap; src: url('/admin/fonts/inter-cyrillic-500-normal.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: Inter; font-style: normal; font-weight: 600; font-display: swap; src: url('/admin/fonts/inter-cyrillic-600-normal.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: Inter; font-style: normal; font-weight: 700; font-display: swap; src: url('/admin/fonts/inter-cyrillic-700-normal.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: Inter; font-style: normal; font-weight: 400; font-display: swap; src: url('/admin/fonts/inter-latin-400-normal.woff2') format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
  @font-face { font-family: Inter; font-style: normal; font-weight: 500; font-display: swap; src: url('/admin/fonts/inter-latin-500-normal.woff2') format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
  @font-face { font-family: Inter; font-style: normal; font-weight: 600; font-display: swap; src: url('/admin/fonts/inter-latin-600-normal.woff2') format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
  @font-face { font-family: Inter; font-style: normal; font-weight: 700; font-display: swap; src: url('/admin/fonts/inter-latin-700-normal.woff2') format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
  :root {
    --app: #f6f7f4; --card: #fff; --soft: #eef1ea; --ink: #292524; --ink-2: #6b7280; --ink-3: #9ca3af;
    --line: #e4e6df; --accent: #65a30d; --accent-soft: #f0f5e3; --accent-ink: #4d7c0f;
    --pro: #d97706; --pro-ink: #b45309; --pro-soft: #fff4e5; --family-soft: #f3eee6; --bad: #b42318; --bad-soft: #fdecea;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; }
  body { font: 15px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; color: var(--ink); background: var(--app); }
  button, input, select { font: inherit; }
  button { cursor: pointer; }
  .mark { width: 28px; height: 28px; flex: none; }
  #login-screen { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
  .login-card { width: 100%; max-width: 360px; background: var(--card); border: 1px solid var(--line); border-radius: 20px; padding: 28px 24px 24px; box-shadow: 0 10px 30px rgba(41,37,36,.04); }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 22px; }
  .brand strong { font-size: 18px; letter-spacing: -.02em; }
  label { display: block; font-size: 13px; color: var(--ink-2); margin: 0 0 6px; }
  input[type=password], input[type=search], input[type=number] {
    width: 100%; border: 1px solid var(--line); background: #fff; border-radius: 12px; padding: 11px 12px; color: var(--ink); outline: none;
  }
  input:focus { border-color: #c5cbb8; }
  .btn { border: 0; border-radius: 12px; padding: 11px 14px; background: #1f1d1b; color: #fff; font-weight: 600; }
  .btn-block { width: 100%; margin-top: 14px; }
  .btn-soft { background: var(--soft); color: var(--ink); border: 1px solid var(--line); }
  .btn-ghost { background: #fff; color: var(--ink); border: 1px solid var(--line); }
  .btn-danger { background: var(--bad-soft); color: var(--bad); border: 1px solid #f3c7c2; }
  #login-msg { min-height: 1.3em; margin: 12px 0 0; font-size: 13px; color: var(--ink-2); }
  #login-msg.bad { color: var(--bad); }
  #app { display: none; min-height: 100vh; }
  #app.on { display: grid; grid-template-columns: 232px 1fr; }
  aside { background: #fbfbf9; border-right: 1px solid var(--line); padding: 22px 14px; display: flex; flex-direction: column; min-height: 100vh; }
  .side-brand { display: flex; align-items: center; gap: 10px; padding: 0 8px 18px; }
  .side-brand small { display: block; color: var(--ink-3); font-size: 12px; }
  nav { display: flex; flex-direction: column; gap: 4px; }
  nav button { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; border: 0; background: transparent; color: var(--ink-2); border-radius: 12px; padding: 10px 12px; }
  nav button.on { background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; }
  .side-foot { margin-top: auto; padding-top: 16px; }
  .side-foot button { width: 100%; }
  main { padding: 28px 32px 40px; min-width: 0; }
  h1 { font-size: 28px; margin: 0 0 6px; letter-spacing: -.03em; }
  .lead { margin: 0 0 18px; color: var(--ink-2); }
  .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; }
  .kpi b { display: block; font-size: 26px; letter-spacing: -.03em; }
  .kpi span { color: var(--ink-2); font-size: 13px; }
  .toolbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
  .search { position: relative; flex: 1; min-width: 220px; }
  .search input { padding-left: 34px; }
  .search svg { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: var(--ink-3); }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chips button { border: 1px solid var(--line); background: #fff; color: var(--ink-2); border-radius: 999px; padding: 7px 12px; }
  .chips button.on { background: #1f1d1b; color: #fff; border-color: #1f1d1b; }
  .table-wrap { background: var(--card); border: 1px solid var(--line); border-radius: 18px; overflow: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 12px 14px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th { font-size: 11px; letter-spacing: .06em; color: var(--ink-3); font-weight: 600; }
  tbody tr { cursor: pointer; }
  tbody tr:hover { background: #fafaf7; }
  tbody tr.on { background: var(--accent-soft); }
  .pill { display: inline-block; border-radius: 999px; padding: 2px 8px; font-size: 12px; font-weight: 600; }
  .pill.lite { background: var(--soft); color: var(--ink-2); }
  .pill.pro { background: var(--pro-soft); color: var(--pro-ink); }
  .pill.family { background: var(--family-soft); color: #7c5a32; }
  .muted { color: var(--ink-3); }
  .ok { color: var(--accent-ink); font-weight: 600; }
  .bad { color: var(--bad); font-weight: 600; }
  #msg { min-height: 1.3em; margin: 10px 0 0; font-size: 13px; color: var(--ink-2); }
  #msg.bad { color: var(--bad); }
  .user-card { margin-top: 16px; background: var(--card); border: 1px solid var(--line); border-radius: 18px; padding: 18px; }
  .user-card h2 { margin: 0; font-size: 16px; }
  .user-head { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
  .facts { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; margin-bottom: 16px; }
  .facts div { background: var(--app); border-radius: 12px; padding: 10px 12px; }
  .facts span { display: block; color: var(--ink-3); font-size: 12px; }
  .facts b { font-size: 14px; }
  .actions { display: grid; grid-template-columns: 1.3fr 1fr 1fr .8fr; gap: 14px; }
  .actions h3 { margin: 0 0 8px; font-size: 13px; color: var(--ink-2); font-weight: 600; }
  .row { display: flex; gap: 6px; flex-wrap: wrap; }
  .price-lite, .price-card, .limit-card, .or-card { background: var(--card); border: 1px solid var(--line); border-radius: 18px; padding: 18px 20px; }
  .price-lite { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
  .price-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .price-top { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
  .price-card h2, .limit-card h2, .or-card h2, .price-lite h2 { margin: 0 0 4px; font-size: 16px; }
  .price { font-size: 28px; font-weight: 700; letter-spacing: -.03em; white-space: nowrap; }
  .price small { font-size: 14px; color: var(--ink-2); font-weight: 500; }
  .hit { display: inline-block; margin-left: 6px; background: var(--pro-soft); color: var(--pro-ink); border-radius: 999px; padding: 1px 7px; font-size: 11px; font-weight: 700; }
  .meta { display: flex; justify-content: space-between; gap: 12px; margin-top: 14px; color: var(--ink-2); font-size: 13px; }
  .limit-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
  .or-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
  .or-grid div { background: var(--app); border-radius: 12px; padding: 12px; }
  .or-grid span { display: block; color: var(--ink-3); font-size: 12px; }
  .or-grid b { font-size: 22px; }
  .note { margin: 14px 0 0; color: var(--ink-2); font-size: 13px; }
  @media (max-width: 980px) {
    #app.on { grid-template-columns: 1fr; }
    aside { min-height: 0; border-right: 0; border-bottom: 1px solid var(--line); }
    .kpis, .facts, .actions, .limit-grid, .or-grid, .price-grid { grid-template-columns: 1fr 1fr; }
    main { padding: 20px 16px 32px; }
  }
</style>
</head>
<body>
<div id="login-screen">
  <form class="login-card" id="login">
    <div class="brand">
      <svg class="mark" viewBox="0 0 32 32" aria-hidden="true">
        <rect x="2" y="2" width="28" height="28" rx="8" fill="#f0f5e3"/>
        <path d="M8 11V8h3M21 8h3v3M24 21v3h-3M11 24H8v-3" fill="none" stroke="#4d7c0f" stroke-width="1.6" stroke-linecap="round"/>
        <path d="M11.2 18.2c0-2.4 1.5-4.1 3.3-4.6.4-1.8 1.9-3.1 3.6-3.1 1.6 0 3 1.1 3.5 2.7 1.7.3 3 1.8 3 3.6 0 .5-.1 1-.3 1.4H11.6c-.2-.4-.4-.9-.4-1.4z" fill="#fff" stroke="#292524" stroke-width="1.2"/>
        <path d="M12.2 19.6h8.2v1.5c0 .7-.6 1.3-1.3 1.3h-5.6c-.7 0-1.3-.6-1.3-1.3v-1.5z" fill="#d26040"/>
      </svg>
      <strong>СканРецепт</strong>
    </div>
    <label for="pw">Пароль</label>
    <input id="pw" type="password" autocomplete="current-password">
    <button class="btn btn-block" type="submit" id="login-btn">Войти</button>
    <p id="login-msg"></p>
  </form>
</div>
<div id="app">
  <aside>
    <div class="side-brand">
      <svg class="mark" viewBox="0 0 32 32" aria-hidden="true">
        <rect x="2" y="2" width="28" height="28" rx="8" fill="#f0f5e3"/>
        <path d="M8 11V8h3M21 8h3v3M24 21v3h-3M11 24H8v-3" fill="none" stroke="#4d7c0f" stroke-width="1.6" stroke-linecap="round"/>
        <path d="M11.2 18.2c0-2.4 1.5-4.1 3.3-4.6.4-1.8 1.9-3.1 3.6-3.1 1.6 0 3 1.1 3.5 2.7 1.7.3 3 1.8 3 3.6 0 .5-.1 1-.3 1.4H11.6c-.2-.4-.4-.9-.4-1.4z" fill="#fff" stroke="#292524" stroke-width="1.2"/>
        <path d="M12.2 19.6h8.2v1.5c0 .7-.6 1.3-1.3 1.3h-5.6c-.7 0-1.3-.6-1.3-1.3v-1.5z" fill="#d26040"/>
      </svg>
      <div><strong>СканРецепт</strong><small>Админка</small></div>
    </div>
    <nav>
      <button type="button" data-sec="users" class="on">Пользователи</button>
      <button type="button" data-sec="limits">Лимиты</button>
      <button type="button" data-sec="prices">Цены</button>
      <button type="button" data-sec="settings">Настройки</button>
    </nav>
    <div class="side-foot">
      <button class="btn btn-ghost" type="button" id="logout">Выйти</button>
    </div>
  </aside>
  <main>
    <section id="sec-users">
      <h1>Пользователи</h1>
      <p class="lead">Тариф, оплата, пробный срок, квота и блок. Выбранная строка открывает действия ниже.</p>
      <div class="kpis">
        <div class="kpi"><b id="kpi-all">0</b><span>всего</span></div>
        <div class="kpi"><b id="kpi-paid">0</b><span>PRO и Семья</span></div>
        <div class="kpi"><b id="kpi-trial">0</b><span>пробный</span></div>
        <div class="kpi"><b id="kpi-block">0</b><span>блок</span></div>
      </div>
      <div class="toolbar">
        <div class="search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3-3"/></svg>
          <input id="q" type="search" placeholder="Поиск по email">
        </div>
        <div class="chips" id="filters">
          <button type="button" data-filter="all" class="on">Все</button>
          <button type="button" data-filter="lite">Лайт</button>
          <button type="button" data-filter="pro">PRO</button>
          <button type="button" data-filter="family">Семья</button>
          <button type="button" data-filter="block">Блок</button>
        </div>
      </div>
      <div class="table-wrap" id="table"></div>
      <div id="picked"></div>
      <p id="msg"></p>
    </section>
    <section id="sec-limits" hidden>
      <h1>Лимиты</h1>
      <p class="lead">Недельные сканы продуктов на аккаунт. Окно обновляется в понедельник в 00:00 по Москве.</p>
      <div class="limit-grid">
        <div class="limit-card"><h2>Гость</h2><p class="lead">без аккаунта</p><div class="price">${guestScans}</div><p class="note">сканов в неделю</p></div>
        <div class="limit-card"><h2>Лайт</h2><p class="lead">бесплатный тариф</p><div class="price">${liteScans}</div><p class="note">скан в неделю</p></div>
        <div class="limit-card"><h2>PRO</h2><p class="lead">личный тариф</p><div class="price">${proScans}</div><p class="note">сканов в неделю</p></div>
        <div class="limit-card"><h2>Семья</h2><p class="lead">до 5 устройств</p><div class="price">${familyScans}</div><p class="note">сканов в неделю</p></div>
      </div>
      <div class="or-card">
        <h2>OpenRouter</h2>
        <p class="lead">Лимиты ключа распознавания. Модель для этого не вызывается.</p>
        <div id="or-body"><p class="note">Лимит не прочитан.</p></div>
      </div>
    </section>
    <section id="sec-prices" hidden>
      <h1>Цены</h1>
      <p class="lead">Текущие тарифы витрины. Лайт бесплатный, платные продукты как на странице PRO.</p>
      <div class="price-lite">
        <div><h2>Лайт</h2><p class="lead" style="margin:0">${liteScans} скан в неделю, без оплаты</p></div>
        <div class="price">0 ₽</div>
      </div>
      <div class="price-grid">
        <div class="price-card">
          <div class="price-top"><div><h2>PRO Месяц</h2><p class="lead" style="margin:0">ИИ-скан, КБЖУ и авторские рецепты</p></div><div class="price">${proMonth} ₽ <small>/мес</small></div></div>
          <div class="meta"><span>${proScans} сканов в неделю</span><span>1 месяц доступа</span></div>
        </div>
        <div class="price-card">
          <div class="price-top"><div><h2>PRO Год <span class="hit">хит</span></h2><p class="lead" style="margin:0">Один платёж за год, без ежемесячных списаний</p></div><div class="price">${proYear.toLocaleString('ru-RU')} ₽ <small>/год</small></div></div>
          <div class="meta"><span>${proScans} сканов в неделю</span><span>12 месяцев доступа</span></div>
        </div>
        <div class="price-card">
          <div class="price-top"><div><h2>PRO Семья</h2><p class="lead" style="margin:0">Общая Кладовая и список покупок</p></div><div class="price">${familyMonth.toLocaleString('ru-RU')} ₽ <small>/мес</small></div></div>
          <div class="meta"><span>${familyScans} сканов в неделю</span><span>до 5 устройств</span></div>
        </div>
        <div class="price-card">
          <div class="price-top"><div><h2>PRO Семья Год</h2><p class="lead" style="margin:0">Год семейного доступа</p></div><div class="price">${familyYear.toLocaleString('ru-RU')} ₽ <small>/год</small></div></div>
          <div class="meta"><span>${familyScans} сканов в неделю</span><span>до 5 устройств</span></div>
        </div>
      </div>
      <p class="note">Эти суммы сейчас стоят на странице PRO. Оплата на сайте идёт через Robokassa.</p>
    </section>
    <section id="sec-settings" hidden>
      <h1>Настройки</h1>
      <p class="lead">Пароль панели хранится в этом браузере. Выход стирает его здесь.</p>
      <button class="btn btn-ghost" type="button" id="logout-settings">Выйти</button>
    </section>
  </main>
</div>
<script>
(function () {
  var pagesHost =
    location.hostname === 'scanrecipe.ru' ||
    location.hostname === 'www.scanrecipe.ru' ||
    location.hostname === 'scanrecipe.online' ||
    location.hostname === 'www.scanrecipe.online' ||
    location.hostname.slice(-10) === '.github.io';
  if (pagesHost) {
    location.replace('https://api.scanrecipe.ru/admin');
    return;
  }
  var pwEl = document.getElementById('pw');
  var loginScreen = document.getElementById('login-screen');
  var appEl = document.getElementById('app');
  var loginMsg = document.getElementById('login-msg');
  var loginBtn = document.getElementById('login-btn');
  var msgEl = document.getElementById('msg');
  var tableEl = document.getElementById('table');
  var pickedEl = document.getElementById('picked');
  var orBody = document.getElementById('or-body');
  var planName = { lite: 'Лайт', pro: 'PRO', family: 'Семья' };
  var users = [];
  var selectedId = null;
  var filter = 'all';
  var query = '';
  var listBusy = false;
  var listSeq = 0;
  var LIST_TIMEOUT_MS = 30000;
  pwEl.value = localStorage.getItem('sr_admin_pw') || '';

  function sayLogin(text, bad) {
    loginMsg.textContent = text || '';
    loginMsg.className = bad ? 'bad' : '';
  }
  function say(text, bad) {
    msgEl.textContent = text || '';
    msgEl.className = bad ? 'bad' : '';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function mskDate(iso) {
    if (!iso) return 'нет';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return 'нет';
    return d.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  function mskDayMonth(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit' });
  }
  function mskDateTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '');
  }
  function rubKop(kop) {
    if (kop === null || kop === undefined || kop === '') return 'нет';
    var n = Number(kop);
    if (!isFinite(n)) return 'нет';
    return (n / 100).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' ₽';
  }
  function usd(n) {
    if (n === null || n === undefined || n === '') return '';
    var x = Number(n);
    if (!isFinite(x)) return '';
    return x.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 4 }) + ' $';
  }
  function showNum(n) {
    return n === null || n === undefined || n === '' || !isFinite(Number(n)) ? 'не прочитан' : String(n);
  }
  function setLoginBusy(busy) {
    if (loginBtn) loginBtn.disabled = !!busy;
  }
  function request(action, extra) {
    var body = { action: action };
    if (extra) {
      for (var k in extra) body[k] = extra[k];
    }
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    var opts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-password': pwEl.value },
      body: JSON.stringify(body)
    };
    if (controller) {
      opts.signal = controller.signal;
      timer = setTimeout(function () { controller.abort(); }, LIST_TIMEOUT_MS);
    }
    return fetch('/api/admin', opts).then(function (r) {
      return r.json().catch(function () { return { error: 'bad_response' }; }).then(function (j) {
        if (timer) clearTimeout(timer);
        return { status: r.status, json: j };
      });
    }, function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }
  function failText(res) {
    if (res.status === 401 || res.status === 403) return 'Неверный пароль';
    if (res.status === 429) return 'Слишком много неверных попыток. Подождите 15 минут.';
    if (res.json && res.json.error === 'admin_not_configured') return 'Пароль админки не задан';
    if (res.json && res.json.error === 'db_not_configured') return 'База не настроена';
    return 'Список не открылся';
  }
  function catchText(err) {
    if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      return 'Сервер не ответил за 30 секунд. Нажмите «Войти» ещё раз.';
    }
    return 'Список не открылся';
  }
  function showListLoading() {
    tableEl.innerHTML = '<p class="note" style="padding:16px">Загрузка списка…</p>';
    say('Загрузка списка…');
  }
  function showLogin() {
    appEl.className = '';
    loginScreen.style.display = 'flex';
  }
  function showApp() {
    loginScreen.style.display = 'none';
    appEl.className = 'on';
  }
  function selected() {
    for (var i = 0; i < users.length; i++) if (users[i].id === selectedId) return users[i];
    return null;
  }
  function visible() {
    var q = query.trim().toLowerCase();
    return users.filter(function (u) {
      if (q && String(u.email || '').toLowerCase().indexOf(q) === -1) return false;
      if (filter === 'block') return !!u.blocked;
      if (filter === 'lite' || filter === 'pro' || filter === 'family') return u.plan === filter;
      return true;
    });
  }
  function trialText(u) {
    if (u.trial_active && u.trial) return 'до ' + mskDayMonth(u.trial);
    if (u.trial) return 'истёк';
    return 'нет';
  }
  function renderKpis() {
    var paid = 0, trial = 0, block = 0;
    users.forEach(function (u) {
      if (u.plan === 'pro' || u.plan === 'family') paid += 1;
      if (u.trial_active) trial += 1;
      if (u.blocked) block += 1;
    });
    document.getElementById('kpi-all').textContent = String(users.length);
    document.getElementById('kpi-paid').textContent = String(paid);
    document.getElementById('kpi-trial').textContent = String(trial);
    document.getElementById('kpi-block').textContent = String(block);
  }
  function renderTable() {
    var rows = visible();
    if (!users.length) {
      tableEl.innerHTML = '<p class="note" style="padding:16px">Пользователей нет.</p>';
      return;
    }
    if (!rows.length) {
      tableEl.innerHTML = '<p class="note" style="padding:16px">Никого не нашлось.</p>';
      return;
    }
    tableEl.innerHTML = '<table><thead><tr>' +
      '<th>EMAIL</th><th>ТАРИФ</th><th>ОПЛАЧЕН ДО</th><th>СУММА</th><th>ДАТА ОПЛАТЫ</th><th>ПРОБНЫЙ</th><th>КВОТА</th><th>БЛОК</th>' +
      '</tr></thead><tbody>' + rows.map(function (u) {
        var trial = trialText(u);
        return '<tr data-id="' + esc(u.id) + '"' + (u.id === selectedId ? ' class="on"' : '') + '>' +
          '<td>' + esc(u.email) + '</td>' +
          '<td><span class="pill ' + esc(u.plan) + '">' + esc(planName[u.plan] || u.plan) + '</span></td>' +
          '<td class="' + (u.paid_until ? '' : 'muted') + '">' + esc(u.paid_until ? mskDate(u.paid_until) : 'нет') + '</td>' +
          '<td class="' + (u.last_paid_amount_kop == null ? 'muted' : '') + '">' + esc(rubKop(u.last_paid_amount_kop)) + '</td>' +
          '<td class="' + (u.last_paid_at ? '' : 'muted') + '">' + esc(u.last_paid_at ? mskDate(u.last_paid_at) : 'нет') + '</td>' +
          '<td class="' + (u.trial_active ? 'ok' : 'muted') + '">' + esc(trial) + '</td>' +
          '<td>' + esc(String(u.used)) + ' / ' + esc(String(u.limit)) + '</td>' +
          '<td class="' + (u.blocked ? 'bad' : 'muted') + '">' + (u.blocked ? 'да' : 'нет') + '</td>' +
          '</tr>';
      }).join('') + '</tbody></table>';
  }
  function renderPicked() {
    var u = selected();
    if (!u) {
      pickedEl.innerHTML = '';
      return;
    }
    var pay = u.last_paid_amount_kop == null ? 'нет' : (rubKop(u.last_paid_amount_kop) + (u.last_paid_at ? ', ' + mskDate(u.last_paid_at) : ''));
    pickedEl.innerHTML = '<div class="user-card">' +
      '<div class="user-head"><h2>Выбранный аккаунт</h2><span class="muted">' + esc(u.email) + '</span></div>' +
      '<div class="facts">' +
        '<div><span>Тариф</span><b>' + esc(planName[u.plan] || u.plan) + '</b></div>' +
        '<div><span>Оплачен до</span><b>' + esc(u.paid_until ? mskDate(u.paid_until) : 'нет') + '</b></div>' +
        '<div><span>Оплата</span><b>' + esc(pay) + '</b></div>' +
        '<div><span>Пробный</span><b>' + esc(u.trial_active ? 'да' : 'нет') + '</b></div>' +
        '<div><span>Квота</span><b>' + esc(String(u.used)) + ' / ' + esc(String(u.limit)) + ' за неделю</b></div>' +
        '<div><span>Блок</span><b>' + (u.blocked ? 'да' : 'нет') + '</b></div>' +
      '</div>' +
      '<div class="actions">' +
        '<div><h3>Сменить тариф</h3><div class="row">' +
          '<button type="button" class="btn btn-soft" data-plan="lite">Лайт</button>' +
          '<button type="button" class="btn btn-soft" data-plan="pro">PRO</button>' +
          '<button type="button" class="btn btn-soft" data-plan="family">Семья</button>' +
        '</div><div class="row" style="margin-top:8px">' +
          '<button type="button" class="btn btn-ghost" data-months="1">1 месяц</button>' +
          '<button type="button" class="btn btn-ghost" data-months="12">12 месяцев</button>' +
        '</div></div>' +
        '<div><h3>Пробный PRO</h3><div class="row">' +
          '<button type="button" class="btn btn-ghost" data-trial="7">Дать 7 дней</button>' +
          '<button type="button" class="btn btn-ghost" data-trial="0">Снять</button>' +
        '</div></div>' +
        '<div><h3>Квота на неделю</h3><div class="row">' +
          '<input id="quota" type="number" min="0" value="' + (u.override === null || u.override === undefined ? '' : esc(String(u.override))) + '" placeholder="' + esc(String(u.limit)) + '">' +
          '<button type="button" class="btn" data-quota="1">Задать</button>' +
        '</div></div>' +
        '<div><h3>Доступ</h3>' +
          '<button type="button" class="btn btn-danger" data-block="' + (u.blocked ? '0' : '1') + '">' + (u.blocked ? 'Разблокировать' : 'Заблокировать') + '</button>' +
        '</div>' +
      '</div></div>';
  }
  function renderUsers() {
    renderKpis();
    renderTable();
    renderPicked();
  }
  function renderOpenRouter(data) {
    if (!data || data.read !== true) {
      orBody.innerHTML = '<p class="note">Лимит не прочитан.</p>';
      return;
    }
    var credits = data.credits || {};
    var creditHtml;
    if (credits.read === true && credits.remaining !== null && credits.remaining !== undefined) {
      creditHtml = '<div><span>Остаток кредитов</span><b>' + esc(usd(credits.remaining)) + '</b></div>';
    } else if (credits.reason === 'management_key') {
      creditHtml = '<p class="note">Остаток баланса OpenRouter читается ключом управления. Этот ключ распознавания его не показывает.</p>';
    } else {
      creditHtml = '<p class="note">Остаток баланса не прочитан.</p>';
    }
    var capHtml = '';
    if (data.cap_set) {
      capHtml = '<div><span>Остаток лимита ключа</span><b>' + esc(data.cap_remaining === null || data.cap_remaining === undefined ? 'не прочитан' : usd(data.cap_remaining)) + '</b></div>';
    }
    var reset = data.day_resets_at ? mskDateTime(data.day_resets_at) : '';
    orBody.innerHTML =
      '<div class="or-grid">' +
        '<div><span>Бесплатные запросы сегодня, израсходовано</span><b>' + esc(showNum(data.free_used)) + '</b></div>' +
        '<div><span>Лимит на сегодня</span><b>' + esc(showNum(data.free_limit)) + '</b></div>' +
        '<div><span>Осталось сегодня</span><b>' + esc(showNum(data.free_remaining)) + '</b></div>' +
        '<div><span>Расход этого ключа</span><b>' + esc(data.usage === null || data.usage === undefined ? 'не прочитан' : usd(data.usage)) + '</b></div>' +
        capHtml +
      '</div>' +
      (reset ? '<p class="note">День бесплатных запросов сбрасывается ' + esc(reset) + ' по Москве.</p>' : '') +
      creditHtml;
  }
  function loadOpenRouter() {
    orBody.innerHTML = '<p class="note">Читаем лимит…</p>';
    return request('openrouter_limits').then(function (res) {
      if (res.status !== 200 || !res.json) {
        orBody.innerHTML = '<p class="note">Лимит не прочитан.</p>';
        return;
      }
      renderOpenRouter(res.json);
    }).catch(function () {
      orBody.innerHTML = '<p class="note">Лимит не прочитан.</p>';
    });
  }
  function loadList(refresh) {
    if (listBusy) return Promise.resolve(false);
    listBusy = true;
    var seq = ++listSeq;
    if (!refresh) {
      sayLogin('Входим…');
      setLoginBusy(true);
    }
    showApp();
    showListLoading();
    return request('list').then(function (res) {
      if (seq !== listSeq) return false;
      listBusy = false;
      setLoginBusy(false);
      if (res.status !== 200 || !res.json || !res.json.users) {
        users = [];
        selectedId = null;
        showLogin();
        sayLogin(failText(res), true);
        return false;
      }
      localStorage.setItem('sr_admin_pw', pwEl.value);
      users = res.json.users;
      if (selectedId && !selected()) selectedId = users.length ? users[0].id : null;
      if (!selectedId && users.length) selectedId = users[0].id;
      showApp();
      sayLogin('');
      renderUsers();
      say(users.length + ' пользователей');
      return true;
    }).catch(function (err) {
      if (seq !== listSeq) return false;
      listBusy = false;
      setLoginBusy(false);
      showLogin();
      sayLogin(catchText(err), true);
      return false;
    });
  }
  function mutate(action, extra) {
    say('Сохранение…');
    return request(action, extra).then(function (res) {
      if (res.status !== 200) {
        say('Не сохранилось', true);
        return;
      }
      return loadList(true);
    }).catch(function (err) {
      say(catchText(err) === 'Список не открылся' ? 'Не сохранилось' : catchText(err), true);
    });
  }
  function openSection(name) {
    ['users', 'limits', 'prices', 'settings'].forEach(function (id) {
      document.getElementById('sec-' + id).hidden = id !== name;
    });
    var buttons = document.querySelectorAll('nav button');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].className = buttons[i].getAttribute('data-sec') === name ? 'on' : '';
    }
    if (name === 'limits') loadOpenRouter();
  }
  function logout() {
    listSeq += 1;
    listBusy = false;
    setLoginBusy(false);
    localStorage.removeItem('sr_admin_pw');
    pwEl.value = '';
    users = [];
    selectedId = null;
    showLogin();
    sayLogin('');
  }
  document.getElementById('login').addEventListener('submit', function (e) {
    e.preventDefault();
    if (listBusy) return;
    sayLogin('Входим…');
    setLoginBusy(true);
    loadList();
  });
  document.getElementById('logout').addEventListener('click', logout);
  document.getElementById('logout-settings').addEventListener('click', logout);
  document.querySelector('nav').addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-sec')) openSection(t.getAttribute('data-sec'));
  });
  document.getElementById('q').addEventListener('input', function (e) {
    query = e.target.value || '';
    renderTable();
  });
  document.getElementById('filters').addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.getAttribute || !t.getAttribute('data-filter')) return;
    filter = t.getAttribute('data-filter');
    var buttons = document.querySelectorAll('#filters button');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].className = buttons[i].getAttribute('data-filter') === filter ? 'on' : '';
    }
    renderTable();
  });
  tableEl.addEventListener('click', function (e) {
    var tr = e.target;
    while (tr && tr !== tableEl && !(tr.getAttribute && tr.getAttribute('data-id'))) tr = tr.parentNode;
    if (!tr || tr === tableEl) return;
    selectedId = tr.getAttribute('data-id');
    renderTable();
    renderPicked();
  });
  pickedEl.addEventListener('click', function (e) {
    var t = e.target;
    var u = selected();
    if (!u || !t || !t.getAttribute) return;
    if (t.getAttribute('data-plan')) {
      var plan = t.getAttribute('data-plan');
      var months = plan === 'lite' ? 0 : 1;
      mutate('set_plan', { user_id: u.id, plan: plan, months: months });
    } else if (t.getAttribute('data-months')) {
      var monthsN = Number(t.getAttribute('data-months'));
      var nextPlan = u.plan === 'lite' ? 'pro' : u.plan;
      mutate('set_plan', { user_id: u.id, plan: nextPlan, months: monthsN });
    } else if (t.getAttribute('data-trial')) {
      mutate('set_trial', { user_id: u.id, days: Number(t.getAttribute('data-trial')) });
    } else if (t.getAttribute('data-quota')) {
      var inp = document.getElementById('quota');
      var raw = inp ? String(inp.value).trim() : '';
      mutate('set_quota', { user_id: u.id, quota: raw === '' ? null : Number(raw) });
    } else if (t.getAttribute('data-block')) {
      mutate('set_blocked', { user_id: u.id, blocked: t.getAttribute('data-block') === '1' });
    }
  });
  if (pwEl.value) {
    sayLogin('Входим…');
    showApp();
    showListLoading();
    loadList();
  }
})();
</script>
</body>
</html>`;
}

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
  if (req.method === 'GET') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.end(adminHtml());
    return;
  }
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });

  const pw = req.headers['x-admin-password'];
  const pwGiven = Array.isArray(pw) ? pw[0] : pw;
  if (!process.env.ADMIN_PASSWORD?.trim()) {
    return sendJson(res, 503, { error: 'admin_not_configured' });
  }

  const passwordOk = adminPasswordOk(pwGiven);
  const sql = db();
  if (!sql) return sendJson(res, 503, { error: 'db_not_configured' });

  try {
    await ensureSchema(sql);

    if (!passwordOk) {
      try {
        const failed = await noteFailedLogin(req, sql);
        if (failed !== null && failed > ADMIN_BURST.max) {
          return sendJson(res, 429, {
            error: 'rate_limited',
            detail: 'слишком много неверных попыток — подождите 15 минут',
          });
        }
      } catch (e) {
        console.error('[admin] guard error:', errMsg(e));
      }
      return sendJson(res, 401, { error: 'bad_admin_password' });
    }

    try {
      await clearFailedLogin(req, sql);
    } catch {
      /* счётчик не мешает верному входу */
    }

    let body: { action?: unknown; user_id?: unknown; plan?: unknown; quota?: unknown; blocked?: unknown; days?: unknown; months?: unknown };
    try {
      body = readBody(req);
    } catch {
      return sendJson(res, 400, { error: 'bad_json' });
    }

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    switch (body.action) {
      case 'list': {
        const week = mskWeekStart();
        const rows = await sql`
          SELECT u.id, u.email, u.plan, u.quota_override, u.is_blocked, u.created_at, u.trial_ends_at, u.paid_until,
                 COALESCE(s.count, 0) AS used,
                 pay.amount AS last_paid_amount,
                 pay.paid_at AS last_paid_at
          FROM users u
          LEFT JOIN scan_usage s ON s.user_id = u.id AND s.week_start = ${week}
          LEFT JOIN (
            SELECT DISTINCT ON (p.user_id)
                   p.user_id,
                   p.amount,
                   COALESCE(p.updated_at, p.created_at) AS paid_at
            FROM payments p
            WHERE p.status = 'paid'
              AND p.user_id IS NOT NULL
            ORDER BY p.user_id, COALESCE(p.updated_at, p.created_at) DESC, p.id DESC
          ) pay ON pay.user_id = u.id
          ORDER BY u.created_at DESC
          LIMIT 500`;
        const users = (rows as unknown as Array<{
          id: string;
          email: string;
          plan: string;
          quota_override: number | null;
          is_blocked: boolean;
          created_at: Date | string;
          trial_ends_at: Date | string | null;
          paid_until: Date | string | null;
          used: number;
          last_paid_amount: number | string | null;
          last_paid_at: Date | string | null;
        }>).map((u) => {
          const basePlan = normalizePlan(u.plan);
          const paidPlan = !paidPlanActive(basePlan, u.paid_until) ? 'lite' : basePlan;
          const effPlan = effectivePlan(paidPlan, u.trial_ends_at);
          const limit = effectiveQuota(effPlan, u.quota_override);
          const trial = trialDate(u.trial_ends_at);
          const paid = trialDate(u.paid_until);
          const lastPaidAt = trialDate(u.last_paid_at);
          const lastPaidKopRaw = u.last_paid_amount;
          const lastPaidKop =
            lastPaidKopRaw === null || lastPaidKopRaw === undefined || lastPaidKopRaw === ''
              ? null
              : Number(lastPaidKopRaw);
          const nowMs = Date.now();
          return {
            id: u.id,
            email: u.email,
            plan: basePlan,
            eff_plan: effPlan,
            paid_until: paid === null ? null : paid.toISOString(),
            paid_active: paid !== null && paid.getTime() > nowMs,
            last_paid_amount_kop:
              lastPaidKop === null || !Number.isFinite(lastPaidKop) ? null : Math.round(lastPaidKop),
            last_paid_at: lastPaidAt === null ? null : lastPaidAt.toISOString(),
            used: u.used,
            limit,
            left: Math.max(0, limit - u.used),
            override: u.quota_override,
            blocked: u.is_blocked,
            trial: trial === null ? null : trial.toISOString(),
            trial_active: trial !== null && trial.getTime() > nowMs,
            trial_days_left:
              trial === null
                ? null
                : Math.max(0, Math.ceil((trial.getTime() - nowMs) / 86400_000)),
          };
        });
        return sendJson(res, 200, { users, weekStart: week });
      }

      case 'set_plan': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        const plan = normalizePlan(body.plan);
        if (!uid) return sendJson(res, 400, { error: 'bad_user_id' });
        let months = 1;
        if (typeof body.months === 'number' && Number.isFinite(body.months) && body.months >= 0 && body.months <= 36) {
          months = Math.floor(body.months);
        }
        const upd = await sql`
          UPDATE users
          SET plan = ${plan},
              paid_until = CASE WHEN ${plan} = 'lite' THEN NULL ELSE now() + (${months} * interval '1 month') END,
              plan_updated_at = now()
          WHERE id = ${uid}
          RETURNING id`;
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, plan, months });
      }

      case 'set_quota': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) return sendJson(res, 400, { error: 'bad_user_id' });
        let override: number | null = null;
        if (typeof body.quota === 'number' && Number.isFinite(body.quota) && body.quota >= 0) {
          override = Math.floor(body.quota);
        } else if (body.quota !== null && body.quota !== undefined && body.quota !== '') {
          return sendJson(res, 400, { error: 'bad_quota' });
        }
        const upd = await sql`UPDATE users SET quota_override = ${override} WHERE id = ${uid} RETURNING id`;
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, quota_override: override });
      }

      case 'set_blocked': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) return sendJson(res, 400, { error: 'bad_user_id' });
        const blocked = body.blocked === true;
        const upd = await sql`UPDATE users SET is_blocked = ${blocked} WHERE id = ${uid} RETURNING id`;
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, blocked });
      }

      case 'set_trial': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) return sendJson(res, 400, { error: 'bad_user_id' });
        let days: number | null = null;
        if (typeof body.days === 'number' && Number.isFinite(body.days) && body.days >= 0) {
          days = Math.floor(body.days);
        }
        if (days === null) {
          return sendJson(res, 400, { error: 'bad_days', detail: 'days — число: 0 снять, >0 продлить/назначить' });
        }
        const upd = await sql`
          UPDATE users SET trial_ends_at = CASE
            WHEN ${days}::int <= 0 THEN NULL
            ELSE GREATEST(COALESCE(trial_ends_at, 'epoch'::timestamptz), now())
                 + make_interval(days => ${days}::int)
          END
          WHERE id = ${uid}
          RETURNING trial_ends_at`;
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        const newEnd = (upd[0] as { trial_ends_at: Date | string | null }).trial_ends_at;
        return sendJson(res, 200, {
          ok: true,
          user_id: uid,
          trial: newEnd === null ? null : new Date(newEnd).toISOString(),
          days,
        });
      }

      case 'openrouter_limits': {
        const limits = await readOpenRouterLimits();
        return sendJson(res, 200, limits);
      }

      default:
        return sendJson(res, 400, { error: 'bad_action' });
    }
  } catch (err) {
    return sendJson(res, 500, { error: 'admin_failed', detail: errMsg(err).slice(0, 200) });
  } finally {
    await sql.end({ timeout: 5 });
  }
}
