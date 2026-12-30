/**
 * Vercel serverless function: /api/admin (+ alias /admin через vercel.json
 * rewrite) — панель администратора СканРецепт, этап 1.
 *
 * GET  /admin          → HTML-панель (ввести пароль админа, хранится в localStorage)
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

/**
 * Тёплый инстанс держит одно соединение. Раньше каждый POST открывал Postgres
 * заново и сразу вызывал sql.end(), поэтому обновление списка снова платило
 * холодный connect. После паузы сокет на замороженном инстансе может быть уже
 * мёртвым: без клиентского срока запрос ждёт до maxDuration 60 с, а браузер
 * показывает Failed to fetch. Ping отличает мёртвый сокет, соединение
 * открывается заново, и список пользователей возвращается. Срок запроса —
 * только запасной выход, если база так и не ответила.
 */
let adminSql: postgres.Sql | null = null;
let adminSqlUrl = '';
let adminSchemaReady = false;

/** Ping ждёт столько же, сколько обычный запрос: холодный Neon раньше отвечал за ~4 с. */
const ADMIN_PING_MS = 8000;
const ADMIN_QUERY_MS = 8000;

function db(): postgres.Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^(postgres|postgresql):\/\//.test(url)) return null;
  if (adminSql && adminSqlUrl === url) return adminSql;
  if (adminSql) {
    const stale = adminSql;
    adminSql = null;
    adminSqlUrl = '';
    stale.end({ timeout: 1 }).catch(() => {});
  }
  adminSqlUrl = url;
  adminSql = postgres(url, {
    max: 1,
    idle_timeout: 10,
    max_lifetime: 60,
    connect_timeout: 8,
    keep_alive: 10,
    prepare: false,
    fetch_types: false,
    connection: { statement_timeout: ADMIN_QUERY_MS, lock_timeout: 3000 },
  });
  return adminSql;
}

function dropAdminSql(sql: postgres.Sql): void {
  if (adminSql === sql) {
    adminSql = null;
    adminSqlUrl = '';
    adminSchemaReady = false;
  }
  sql.end({ timeout: 2 }).catch(() => {});
}

/** Срок на стороне функции: statement_timeout через pooler может не доехать. */
function queryTimeout<T>(promise: Promise<T>, ms: number, sql?: postgres.Sql): Promise<T> {
  let settled = false;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (sql) dropAdminSql(sql);
      reject(new Error('admin_timeout'));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function openAdminSql(): Promise<postgres.Sql | null> {
  let sql = db();
  if (!sql) return null;
  try {
    await queryTimeout(sql`select 1 as ok`, ADMIN_PING_MS, sql);
    return sql;
  } catch {
    dropAdminSql(sql);
    sql = db();
    if (!sql) return null;
    await queryTimeout(sql`select 1 as ok`, ADMIN_QUERY_MS, sql);
    return sql;
  }
}

/** Таблицы и колонки, без которых list, set_plan, set_trial и вход не работают. */
async function adminSchemaPresent(sql: postgres.Sql): Promise<boolean> {
  try {
    const rows = await sql`
      SELECT (
        to_regclass('users') IS NOT NULL
        AND to_regclass('scan_usage') IS NOT NULL
        AND to_regclass('admin_guard') IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'users'
            AND column_name = 'trial_ends_at'
        )
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'users'
            AND column_name = 'paid_until'
        )
        AND to_regclass('payments') IS NOT NULL
      ) AS ok`;
    const ok = (rows[0] as { ok?: unknown } | undefined)?.ok;
    return ok === true || ok === 't' || ok === 1;
  } catch {
    return false;
  }
}

/**
 * Полный SCHEMA_SQL только если схемы ещё нет.
 * На живой базе достаточно одной проверки каталога, без 26 DDL на каждый list.
 */
async function ensureAdminSchema(sql: postgres.Sql): Promise<void> {
  if (adminSchemaReady) return;
  if (await adminSchemaPresent(sql)) {
    adminSchemaReady = true;
    return;
  }
  await ensureSchema(sql);
  adminSchemaReady = true;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

/* ==================== HTML-панель ==================== */

function adminHtml(): string {
  // В клиентском JS внутри — только одинарные/двойные кавычки (без backticks),
  // чтобы не конфликтовать с внешним шаблоном.
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>СканРецепт — админка</title>
<style>
  /* IBM Plex Sans v23: те же variable woff2, что отдавал Google Fonts CSS. Файлы на этом хосте. */
  @font-face {
    font-family: "IBM Plex Sans";
    font-style: normal;
    font-weight: 400 700;
    font-stretch: 100%;
    font-display: swap;
    src: url("/admin/fonts/ibm-plex-sans-cyrillic-ext.woff2") format("woff2");
    unicode-range: U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F;
  }
  @font-face {
    font-family: "IBM Plex Sans";
    font-style: normal;
    font-weight: 400 700;
    font-stretch: 100%;
    font-display: swap;
    src: url("/admin/fonts/ibm-plex-sans-cyrillic.woff2") format("woff2");
    unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116;
  }
  @font-face {
    font-family: "IBM Plex Sans";
    font-style: normal;
    font-weight: 400 700;
    font-stretch: 100%;
    font-display: swap;
    src: url("/admin/fonts/ibm-plex-sans-greek.woff2") format("woff2");
    unicode-range: U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF;
  }
  @font-face {
    font-family: "IBM Plex Sans";
    font-style: normal;
    font-weight: 400 700;
    font-stretch: 100%;
    font-display: swap;
    src: url("/admin/fonts/ibm-plex-sans-vietnamese.woff2") format("woff2");
    unicode-range: U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB;
  }
  @font-face {
    font-family: "IBM Plex Sans";
    font-style: normal;
    font-weight: 400 700;
    font-stretch: 100%;
    font-display: swap;
    src: url("/admin/fonts/ibm-plex-sans-latin-ext.woff2") format("woff2");
    unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF;
  }
  @font-face {
    font-family: "IBM Plex Sans";
    font-style: normal;
    font-weight: 400 700;
    font-stretch: 100%;
    font-display: swap;
    src: url("/admin/fonts/ibm-plex-sans-latin.woff2") format("woff2");
    unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
  }
  :root {
    --bg: #eef2ef;
    --bg-soft: #f7f9f7;
    --ink: #1a2420;
    --muted: #5c6b63;
    --line: #d5ddd7;
    --card: #ffffff;
    --accent: #1f6b4a;
    --accent-soft: #e4f2ea;
    --warn: #9a5b12;
    --warn-soft: #f8edd9;
    --danger: #a61f1f;
    --danger-soft: #f8e4e4;
    --ok: #1f6b4a;
    --ok-soft: #e4f2ea;
    --shadow: 0 1px 2px rgb(26 36 32 / .06), 0 8px 24px rgb(26 36 32 / .04);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    color: var(--ink);
    font: 15px/1.45 "IBM Plex Sans", "Segoe UI", sans-serif;
    background:
      radial-gradient(1200px 420px at 8% -10%, #d9ebe0 0%, transparent 55%),
      radial-gradient(900px 360px at 100% 0%, #e8eee9 0%, transparent 50%),
      var(--bg);
  }
  main { max-width: 1280px; margin: 0 auto; padding: 28px 20px 48px; }
  .brand { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 4px; }
  h1 { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; margin: 0; }
  .brand-mark {
    display: inline-flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; border-radius: 8px;
    background: var(--accent); color: #fff; font-size: 14px; font-weight: 700;
  }
  .sub { color: var(--muted); margin: 0 0 18px; font-size: 13px; max-width: 62ch; }
  .auth {
    display: flex; gap: 8px; flex-wrap: wrap; align-items: center;
    padding: 14px; margin-bottom: 14px;
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    box-shadow: var(--shadow);
  }
  .auth.collapsed { display: none; }
  .session {
    display: none; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 10px 14px; margin-bottom: 14px;
    background: var(--accent-soft); border: 1px solid #c7e0d1; border-radius: 12px;
    font-size: 13px;
  }
  .session.on { display: flex; }
  .session strong { font-weight: 600; }
  .toolbar {
    position: sticky; top: 0; z-index: 20;
    display: grid; gap: 10px;
    padding: 12px; margin-bottom: 12px;
    background: color-mix(in srgb, var(--bg-soft) 88%, white);
    border: 1px solid var(--line); border-radius: 12px;
    backdrop-filter: blur(10px); box-shadow: var(--shadow);
  }
  .toolbar-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .kpi { display: flex; gap: 8px; flex-wrap: wrap; }
  .chip {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 10px; border-radius: 999px;
    background: var(--card); border: 1px solid var(--line);
    font-size: 12px; color: var(--muted); white-space: nowrap;
  }
  .chip b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  .chip.pro { background: var(--accent-soft); border-color: #c7e0d1; color: var(--accent); }
  .chip.trial { background: var(--warn-soft); border-color: #ecd9b4; color: var(--warn); }
  .chip.block { background: var(--danger-soft); border-color: #ecc0c0; color: var(--danger); }
  input, select, button {
    font: inherit; padding: 8px 11px;
    border: 1px solid var(--line); border-radius: 9px; background: var(--card); color: inherit;
  }
  input:focus, select:focus, button:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 35%, white); outline-offset: 1px;
  }
  input[type="search"] { min-width: min(280px, 100%); flex: 1; }
  button {
    cursor: pointer; background: var(--accent); color: #fff; border-color: var(--accent);
    font-weight: 600;
  }
  button:hover { filter: brightness(1.03); }
  button.ghost { background: transparent; color: var(--ink); border-color: var(--line); font-weight: 500; }
  button.ghost:hover { background: #f0f4f1; }
  button.sm { padding: 5px 9px; font-size: 12px; }
  button.apply { background: var(--ink); border-color: var(--ink); }
  .msg { margin: 0 0 12px; font-size: 13px; min-height: 18px; color: var(--muted); }
  .msg.bad { color: var(--danger); font-weight: 600; }
  .msg.ok { color: var(--ok); }
  .wrap {
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    box-shadow: var(--shadow); overflow: auto; max-height: calc(100vh - 220px);
  }
  table { width: 100%; border-collapse: separate; border-spacing: 0; min-width: 1280px; }
  th, td {
    text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--line);
    font-size: 13px; vertical-align: middle;
  }
  th {
    position: sticky; top: 0; z-index: 5;
    background: #f3f6f4; font-weight: 600; white-space: nowrap;
    box-shadow: inset 0 -1px 0 var(--line);
  }
  td.sticky, th.sticky {
    position: sticky; left: 0; z-index: 4;
    background: var(--card); box-shadow: 1px 0 0 var(--line);
    min-width: 200px; max-width: 280px;
  }
  th.sticky { z-index: 6; background: #f3f6f4; }
  tr:hover td { background: #f8fbf9; }
  tr:hover td.sticky { background: #f8fbf9; }
  td input[type=number] { width: 72px; padding: 5px 7px; }
  .plan-cell { display: flex; flex-direction: column; gap: 6px; min-width: 168px; }
  .plan-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .months { display: none; }
  .months.on { display: inline-block; }
  .mono { font-family: ui-monospace, "IBM Plex Mono", monospace; font-size: 11px; color: var(--muted); white-space: nowrap; }
  .email { font-weight: 600; overflow-wrap: anywhere; }
  .pill {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
    white-space: nowrap; border: 1px solid transparent;
  }
  .pill.ok { background: var(--ok-soft); color: var(--ok); border-color: #c7e0d1; }
  .pill.limit { background: var(--warn-soft); color: var(--warn); border-color: #ecd9b4; }
  .pill.block { background: var(--danger-soft); color: var(--danger); border-color: #ecc0c0; }
  .pill.eff { background: var(--accent-soft); color: var(--accent); border-color: #c7e0d1; }
  .pill.muted { background: #eef1ef; color: var(--muted); border-color: var(--line); }
  .pill.paid { background: #e8f0ff; color: #2554a0; border-color: #c9d8f2; }
  .pill.expired { background: #f3f1ee; color: #7a6f62; border-color: #ddd5cb; }
  .empty { padding: 28px 18px; color: var(--muted); text-align: center; }
  .hidden { display: none !important; }
  @media (max-width: 720px) {
    main { padding: 18px 12px 36px; }
    input[type="search"] { min-width: 100%; }
    .wrap { max-height: none; }
  }
</style>
</head>
<body>
<main>
  <div class="brand">
    <span class="brand-mark" aria-hidden="true">С</span>
    <h1>СканРецепт — админка</h1>
  </div>
  <p class="sub">Пользователи, тарифы, оплата, недельные квоты и пробный PRO. Окно сканов — с понедельника 00:00 МСК. Даты в таблице — МСК.</p>

  <div id="auth" class="auth">
    <input id="pw" type="password" placeholder="Пароль админа" autocomplete="current-password" style="min-width: min(240px, 100%)">
    <button id="load" type="button">Войти</button>
    <button id="savepw" class="ghost" type="button">Запомнить</button>
    <button id="forget" class="ghost" type="button">Забыть</button>
  </div>

  <div id="session" class="session">
    <span>Сессия активна · пароль <strong id="pw-state">в памяти браузера</strong></span>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="show-auth" class="ghost sm" type="button">Сменить пароль</button>
      <button id="logout" class="ghost sm" type="button">Выйти</button>
    </div>
  </div>

  <div id="tools" class="toolbar hidden">
    <div class="toolbar-row">
      <input id="q" type="search" placeholder="Поиск по email…" autocomplete="off">
      <select id="f-plan" title="Фильтр тарифа">
        <option value="">Все тарифы</option>
        <option value="lite">Лайт</option>
        <option value="pro">PRO</option>
        <option value="family">Семья</option>
      </select>
      <select id="f-trial" title="Фильтр trial">
        <option value="">Trial: все</option>
        <option value="active">Trial активен</option>
        <option value="none">Без trial</option>
      </select>
      <select id="f-block" title="Фильтр блока">
        <option value="">Блок: все</option>
        <option value="yes">Заблокированы</option>
        <option value="no">Не блок</option>
      </select>
      <select id="f-paid" title="Фильтр оплаты">
        <option value="">Оплата: все</option>
        <option value="active">Оплата активна</option>
        <option value="expired">Оплата истекла</option>
        <option value="none">Без срока</option>
      </select>
      <button id="refresh" class="ghost" type="button">Обновить</button>
    </div>
    <div id="kpi" class="kpi"></div>
  </div>

  <div id="msg" class="msg"></div>
  <div id="tbl"></div>
</main>
<script>
(function () {
  var PW_KEY = 'sr_admin_pw';
  var PLAN_LABEL = { lite: 'Лайт', pro: 'PRO', family: 'Семья' };
  var pwEl = document.getElementById('pw');
  var msgEl = document.getElementById('msg');
  var tblEl = document.getElementById('tbl');
  var authEl = document.getElementById('auth');
  var sessionEl = document.getElementById('session');
  var toolsEl = document.getElementById('tools');
  var kpiEl = document.getElementById('kpi');
  var qEl = document.getElementById('q');
  var fPlan = document.getElementById('f-plan');
  var fTrial = document.getElementById('f-trial');
  var fBlock = document.getElementById('f-block');
  var fPaid = document.getElementById('f-paid');
  var allUsers = [];
  var loggedIn = false;

  pwEl.value = localStorage.getItem(PW_KEY) || '';

  function say(text, kind) {
    msgEl.textContent = text || '';
    msgEl.className = 'msg' + (kind === 'bad' ? ' bad' : kind === 'ok' ? ' ok' : '');
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fmtMsk(iso, withTime) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    // Компактный МСК для таблицы: 01.11.2026 или 01.11.2026 13:00
    var opts = withTime
      ? { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric' };
    return d.toLocaleString('ru-RU', opts).replace(',', '') + ' МСК';
  }

  function setSession(on) {
    loggedIn = !!on;
    authEl.classList.toggle('collapsed', loggedIn);
    sessionEl.classList.toggle('on', loggedIn);
    toolsEl.classList.toggle('hidden', !loggedIn);
    document.getElementById('pw-state').textContent = localStorage.getItem(PW_KEY)
      ? 'сохранён в браузере'
      : 'только в этой сессии';
  }

  function api(action, extra) {
    var body = Object.assign({ action: action }, extra || {});
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      if (ctrl) ctrl.abort();
    }, 25000);
    var opts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-password': pwEl.value },
      body: JSON.stringify(body)
    };
    if (ctrl) opts.signal = ctrl.signal;
    return fetch('/api/admin', opts).then(function (r) {
      clearTimeout(timer);
      return r.json().catch(function () { return { error: 'bad_response' }; }).then(function (j) {
        return { status: r.status, json: j };
      });
    }).catch(function (e) {
      clearTimeout(timer);
      var err = new Error(timedOut ? 'timeout' : ((e && e.message) || 'network'));
      err.code = timedOut ? 'timeout' : 'network';
      throw err;
    });
  }

  function netMessage(e) {
    if (e && e.code === 'timeout') return 'Сервер не ответил за 25 секунд. Нажмите «Войти» ещё раз.';
    return 'Нет ответа от сервера. Нажмите «Войти» ещё раз.';
  }

  function kpiHtml(users) {
    var total = users.length;
    var pro = 0, trial = 0, blocked = 0;
    for (var i = 0; i < users.length; i++) {
      var u = users[i];
      if (u.eff_plan === 'pro' || u.eff_plan === 'family') pro++;
      if (u.trial_active) trial++;
      if (u.blocked) blocked++;
    }
    return '<span class="chip">Всего <b>' + total + '</b></span>' +
      '<span class="chip pro">PRO/Семья <b>' + pro + '</b></span>' +
      '<span class="chip trial">Trial <b>' + trial + '</b></span>' +
      '<span class="chip block">Блок <b>' + blocked + '</b></span>';
  }

  function matches(u) {
    var q = (qEl.value || '').trim().toLowerCase();
    if (q && String(u.email || '').toLowerCase().indexOf(q) === -1) return false;
    if (fPlan.value && u.plan !== fPlan.value) return false;
    if (fTrial.value === 'active' && !u.trial_active) return false;
    if (fTrial.value === 'none' && u.trial) return false;
    if (fBlock.value === 'yes' && !u.blocked) return false;
    if (fBlock.value === 'no' && u.blocked) return false;
    if (fPaid.value === 'active' && !u.paid_active) return false;
    if (fPaid.value === 'expired') {
      if (!u.paid_until || u.paid_active) return false;
    }
    if (fPaid.value === 'none' && u.paid_until) return false;
    return true;
  }

  function statusPill(u) {
    if (u.blocked) return '<span class="pill block">блок</span>';
    if (u.left <= 0) return '<span class="pill limit">лимит</span>';
    return '<span class="pill ok">ок</span>';
  }

  function paidCell(u) {
    if (!u.paid_until) return '<span class="pill muted">нет срока</span>';
    var label = fmtMsk(u.paid_until, false);
    if (u.paid_active) return '<span class="pill paid" title="' + escapeHtml(fmtMsk(u.paid_until, true)) + '">' + escapeHtml(label) + '</span>';
    return '<span class="pill expired" title="Истекла">истекла · ' + escapeHtml(label) + '</span>';
  }

  function fmtRubFromKop(kop) {
    var n = Number(kop);
    if (!isFinite(n)) return '—';
    var rub = n / 100;
    var digits = Math.abs(rub % 1) < 0.001 ? 0 : 2;
    return rub.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: 2 }) + ' ₽';
  }

  function payAmountCell(u) {
    if (u.last_paid_amount_kop === null || u.last_paid_amount_kop === undefined) {
      return '<span class="pill muted">нет платежа</span>';
    }
    return '<span class="pill paid">' + escapeHtml(fmtRubFromKop(u.last_paid_amount_kop)) + '</span>';
  }

  function payDateCell(u) {
    if (!u.last_paid_at) return '<span class="pill muted">нет платежа</span>';
    return '<span class="mono">' + escapeHtml(fmtMsk(u.last_paid_at, true)) + '</span>';
  }

  function planCell(u) {
    var sel = '<select data-act="plan-sel" data-id="' + u.id + '">' +
      ['lite', 'pro', 'family'].map(function (p) {
        return '<option value="' + p + '"' + (u.plan === p ? ' selected' : '') + '>' + PLAN_LABEL[p] + '</option>';
      }).join('') + '</select>';
    var showMonths = u.plan === 'pro' || u.plan === 'family';
    var months = '<select class="months' + (showMonths ? ' on' : '') + '" data-act="months" data-id="' + u.id + '" title="Срок подписки">' +
      '<option value="1">1 мес</option><option value="12">12 мес</option></select>';
    var apply = '<button class="apply sm" data-act="plan-apply" data-id="' + u.id + '" type="button">Применить</button>';
    var eff = '';
    if (u.eff_plan && u.eff_plan !== u.plan) {
      eff = '<span class="pill eff">факт: ' + PLAN_LABEL[u.eff_plan] + '</span>';
    } else if (u.eff_plan) {
      eff = '<span class="pill muted">факт: ' + PLAN_LABEL[u.eff_plan] + '</span>';
    }
    return '<div class="plan-cell"><div class="plan-row">' + sel + months + apply + '</div>' + eff + '</div>';
  }

  function trialCell(u) {
    var html = '';
    if (u.trial) {
      var txt = 'до ' + fmtMsk(u.trial, false);
      if (u.trial_active) {
        txt += ' · ' + (u.trial_days_left <= 0 ? 'посл. день' : u.trial_days_left + ' дн');
        html += '<span class="pill ok">' + escapeHtml(txt) + '</span>';
      } else {
        html += '<span class="pill muted">' + escapeHtml(txt) + ' (истёк)</span>';
      }
      html += ' <button class="ghost sm" data-act="trial" data-id="' + u.id + '" data-val="7" type="button" title="Добавить 7 дней">+7д</button>' +
        ' <button class="ghost sm" data-act="trial" data-id="' + u.id + '" data-val="0" type="button" title="Снять пробный">снять</button>';
    } else {
      html = '<button class="ghost sm" data-act="trial" data-id="' + u.id + '" data-val="7" type="button" title="Пробный PRO на 7 дней">+7д</button>';
    }
    return html;
  }

  function render() {
    kpiEl.innerHTML = kpiHtml(allUsers);
    var users = allUsers.filter(matches);
    if (!allUsers.length) {
      tblEl.innerHTML = '<div class="wrap"><div class="empty">Пока нет зарегистрированных пользователей.</div></div>';
      return;
    }
    if (!users.length) {
      tblEl.innerHTML = '<div class="wrap"><div class="empty">Ничего не найдено по текущему фильтру.</div></div>';
      return;
    }
    var rows = users.map(function (u) {
      var email = '<div class="email">' + escapeHtml(u.email) + '</div>';
      var id = '<span class="mono">' + escapeHtml(u.id.slice(0, 8)) + '</span>';
      var quota = escapeHtml(String(u.used)) + ' / ' + escapeHtml(String(u.limit));
      if (u.override !== null && u.override !== undefined) quota += ' <span class="mono">(оверрайд)</span>';
      var overrideInput = '<input type="number" min="0" data-act="quota" data-id="' + u.id + '" value="' +
        (u.override === null || u.override === undefined ? '' : u.override) + '" placeholder="тариф">';
      var blocked = '<button class="ghost sm" data-act="blocked" data-id="' + u.id + '" data-val="' + (!u.blocked) + '" data-email="' +
        escapeHtml(u.email) + '" type="button">' + (u.blocked ? 'Разблок.' : 'Блок') + '</button>';
      // created с API — UTC-срез без Z («YYYY-MM-DD HH:MM»); парсим как UTC → показ МСК
      var created;
      if (u.created) {
        var cRaw = String(u.created);
        var cIso = /Z$|[+-]\\d\\d:?\\d\\d$/.test(cRaw) ? cRaw : cRaw.replace(' ', 'T') + 'Z';
        created = '<span class="mono">' + escapeHtml(fmtMsk(cIso, true)) + '</span>';
      } else {
        created = '<span class="mono">—</span>';
      }
      return '<tr>' +
        '<td class="sticky">' + email + '</td>' +
        '<td>' + id + '</td>' +
        '<td>' + planCell(u) + '</td>' +
        '<td>' + paidCell(u) + '</td>' +
        '<td>' + payAmountCell(u) + '</td>' +
        '<td>' + payDateCell(u) + '</td>' +
        '<td>' + trialCell(u) + '</td>' +
        '<td>' + quota + '</td>' +
        '<td>' + overrideInput + '</td>' +
        '<td>' + statusPill(u) + '</td>' +
        '<td>' + created + '</td>' +
        '<td>' + blocked + '</td>' +
        '</tr>';
    }).join('');
    tblEl.innerHTML = '<div class="wrap"><table><thead><tr>' +
      '<th class="sticky">Email</th><th>ID</th><th>Тариф</th><th>Оплачен до</th>' +
      '<th>Сумма оплаты</th><th>Дата оплаты</th><th>Пробный PRO</th>' +
      '<th>Неделя</th><th>Оверрайд</th><th>Статус</th><th>Создан</th><th></th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    bindRows();
  }

  function syncMonthsVisibility(sel) {
    var row = sel.closest('.plan-row');
    if (!row) return;
    var months = row.querySelector('select[data-act=months]');
    if (!months) return;
    var paid = sel.value === 'pro' || sel.value === 'family';
    months.classList.toggle('on', paid);
  }

  function bindRows() {
    tblEl.querySelectorAll('select[data-act=plan-sel]').forEach(function (el) {
      el.addEventListener('change', function () { syncMonthsVisibility(el); });
    });
    tblEl.querySelectorAll('button[data-act=plan-apply]').forEach(function (el) {
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-id');
        var cell = el.closest('.plan-cell');
        var sel = cell.querySelector('select[data-act=plan-sel]');
        var monthsEl = cell.querySelector('select[data-act=months]');
        var plan = sel.value;
        var payload = { user_id: id, plan: plan };
        if (plan === 'pro' || plan === 'family') {
          payload.months = Number(monthsEl.value) || 1;
        }
        el.disabled = true;
        api('set_plan', payload).then(afterMutation).catch(function (e) { say(netMessage(e), 'bad'); }).finally(function () { el.disabled = false; });
      });
    });
    tblEl.querySelectorAll('input[data-act=quota]').forEach(function (el) {
      el.addEventListener('change', function () {
        var v = el.value.trim();
        api('set_quota', { user_id: el.getAttribute('data-id'), quota: v === '' ? null : Number(v) }).then(afterMutation).catch(function (e) { say(netMessage(e), 'bad'); });
      });
    });
    tblEl.querySelectorAll('button[data-act=trial]').forEach(function (el) {
      el.addEventListener('click', function () {
        api('set_trial', { user_id: el.getAttribute('data-id'), days: Number(el.getAttribute('data-val')) }).then(afterMutation).catch(function (e) { say(netMessage(e), 'bad'); });
      });
    });
    tblEl.querySelectorAll('button[data-act=blocked]').forEach(function (el) {
      el.addEventListener('click', function () {
        var willBlock = el.getAttribute('data-val') === 'true';
        var email = el.getAttribute('data-email') || 'пользователя';
        var ok = window.confirm(willBlock
          ? ('Заблокировать ' + email + '?')
          : ('Разблокировать ' + email + '?'));
        if (!ok) return;
        api('set_blocked', { user_id: el.getAttribute('data-id'), blocked: willBlock }).then(afterMutation).catch(function (e) { say(netMessage(e), 'bad'); });
      });
    });
  }

  function applyUsers(users) {
    allUsers = users || [];
    setSession(true);
    render();
  }

  function afterMutation(res) {
    if (res.status !== 200 || res.json.error) {
      say('Ошибка: ' + (res.json.error || res.status), 'bad');
      return;
    }
    say('Готово, ' + new Date().toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' МСК', 'ok');
    return reloadList(true);
  }

  function reloadList(quiet) {
    if (!quiet) say('Загрузка…');
    return api('list').catch(function (e) {
      if (e && e.code === 'timeout') throw e;
      return api('list');
    }).then(function (res) {
      if (res.status === 401 || res.status === 403) {
        setSession(false);
        tblEl.innerHTML = '';
        return say('Неверный пароль админа', 'bad');
      }
      if (res.json.error === 'admin_not_configured') return say('ADMIN_PASSWORD не задан в env Vercel', 'bad');
      if (res.json.error === 'db_not_configured') return say('DATABASE_URL не задан в env Vercel', 'bad');
      if (res.json.error === 'db_unavailable') return say('База сейчас недоступна. Нажмите «Войти» ещё раз.', 'bad');
      if (res.json.error === 'admin_timeout') return say('Сервер не успел загрузить список. Нажмите «Войти» ещё раз.', 'bad');
      if (res.status !== 200 || res.json.error) {
        return say('Ошибка: ' + (res.json.error || res.status), 'bad');
      }
      applyUsers(res.json.users || []);
      if (!quiet) say('Загружено ' + allUsers.length + ' · ' + new Date().toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' МСК', 'ok');
    }).catch(function (e) { say(netMessage(e), 'bad'); });
  }

  function load() { reloadList(false); }

  document.getElementById('load').addEventListener('click', load);
  document.getElementById('refresh').addEventListener('click', load);
  document.getElementById('savepw').addEventListener('click', function () {
    localStorage.setItem(PW_KEY, pwEl.value);
    document.getElementById('pw-state').textContent = 'сохранён в браузере';
    say('Пароль сохранён в этом браузере', 'ok');
  });
  document.getElementById('forget').addEventListener('click', function () {
    localStorage.removeItem(PW_KEY);
    pwEl.value = '';
    document.getElementById('pw-state').textContent = 'только в этой сессии';
    say('Пароль забыт', 'ok');
  });
  document.getElementById('show-auth').addEventListener('click', function () {
    authEl.classList.remove('collapsed');
    pwEl.focus();
  });
  document.getElementById('logout').addEventListener('click', function () {
    setSession(false);
    allUsers = [];
    tblEl.innerHTML = '';
    say('Сессия свёрнута. Пароль в браузере не тронут.', 'ok');
  });
  pwEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') load(); });
  [qEl, fPlan, fTrial, fBlock, fPaid].forEach(function (el) {
    el.addEventListener('input', render);
    el.addEventListener('change', render);
  });

  if (pwEl.value) load();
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

  let sql: postgres.Sql | null;
  try {
    sql = await openAdminSql();
  } catch (e) {
    return sendJson(res, 503, { error: 'db_unavailable', detail: errMsg(e).slice(0, 200) });
  }
  if (!sql) return sendJson(res, 503, { error: 'db_not_configured' });

  if (!adminPasswordOk(pwGiven)) {
    // Этап 1.2: перебор пароля админки — счётчик в БД (надёжен на serverless,
    // где in-memory лимитеры не накапливаются между инстансами): не больше
    // ADMIN_BURST.max неверных попыток за окно с одного IP.
    const ipHash = hashIp(
      clientIp(req.headers),
      process.env.SESSION_SECRET?.trim() || 'scanrecipe-admin',
    );
    try {
      await queryTimeout(ensureAdminSchema(sql), ADMIN_QUERY_MS, sql);
      const winIso = new Date(Date.now() - ADMIN_BURST.windowMs).toISOString();
      const g = await queryTimeout(sql`
        INSERT INTO admin_guard (ip_hash, failed, last_at)
        VALUES (${ipHash}, 1, now())
        ON CONFLICT (ip_hash) DO UPDATE SET
          failed = CASE WHEN admin_guard.last_at < ${winIso} THEN 1 ELSE admin_guard.failed + 1 END,
          last_at = now()
        RETURNING failed`, ADMIN_QUERY_MS, sql);
      const failed = Number((g[0] as { failed: number } | undefined)?.failed ?? 1);
      if (failed > ADMIN_BURST.max) {
        return sendJson(res, 429, {
          error: 'rate_limited',
          detail: 'слишком много неверных попыток — подождите 15 минут',
        });
      }
    } catch (e) {
      // сбой счётчика не должен блокировать вход владельцу — fail-open
      console.error('[admin] guard error:', errMsg(e));
    }
    return sendJson(res, 401, { error: 'bad_admin_password' });
  }
  // Верный пароль — сбрасываем счётчик неудач этого IP
  try {
    const ipHashOk = hashIp(
      clientIp(req.headers),
      process.env.SESSION_SECRET?.trim() || 'scanrecipe-admin',
    );
    await queryTimeout(sql`DELETE FROM admin_guard WHERE ip_hash = ${ipHashOk}`, ADMIN_QUERY_MS, sql);
  } catch {
    /* не критично */
  }

  let body: { action?: unknown; user_id?: unknown; plan?: unknown; quota?: unknown; blocked?: unknown; days?: unknown; months?: unknown };
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body ?? {}) as typeof body);
  } catch {
    return sendJson(res, 400, { error: 'bad_json' });
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  try {
    await queryTimeout(ensureAdminSchema(sql), ADMIN_QUERY_MS, sql);
    switch (body.action) {
      case 'list': {
        const week = mskWeekStart();
        // Один проход по paid-платежам вместо LATERAL на каждую строку users.
        // Колонки last_paid_* те же, что после #48.
        const rows = await queryTimeout(sql`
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
          LIMIT 500`, ADMIN_QUERY_MS, sql);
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
          // Этап 2: платный тариф учитывает срок (paid_until), затем пробный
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
            /** ISO конца пробного или null; после окончания active=false */
            trial: trial === null ? null : trial.toISOString(),
            trial_active: trial !== null && trial.getTime() > nowMs,
            trial_days_left:
              trial === null
                ? null
                : Math.max(0, Math.ceil((trial.getTime() - nowMs) / 86400_000)),
            created:
              u.created_at instanceof Date
                ? u.created_at.toISOString().slice(0, 16).replace('T', ' ')
                : String(u.created_at).slice(0, 16).replace('T', ' '),
          };
        });
        return sendJson(res, 200, { users, weekStart: week });
      }

      case 'set_plan': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        const plan = normalizePlan(body.plan);
        if (!uid) {
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        // Этап 2: у платного тарифа есть срок — ручной оверрайд админа ставит
        // paid_until на `months` месяцев (по умолчанию 1); Лайт гасит срок.
        let months = 1;
        if (typeof body.months === 'number' && Number.isFinite(body.months) && body.months >= 0 && body.months <= 36) {
          months = Math.floor(body.months);
        }
        const upd = await queryTimeout(sql`
          UPDATE users
          SET plan = ${plan},
              paid_until = CASE WHEN ${plan} = 'lite' THEN NULL ELSE now() + (${months} * interval '1 month') END,
              plan_updated_at = now()
          WHERE id = ${uid}
          RETURNING id`, ADMIN_QUERY_MS, sql);
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, plan, months });
      }

      case 'set_quota': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) {
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        let override: number | null = null;
        if (typeof body.quota === 'number' && Number.isFinite(body.quota) && body.quota >= 0) {
          override = Math.floor(body.quota);
        } else if (body.quota !== null && body.quota !== undefined && body.quota !== '') {
          return sendJson(res, 400, { error: 'bad_quota' });
        }
        const upd = await queryTimeout(sql`
          UPDATE users SET quota_override = ${override} WHERE id = ${uid} RETURNING id`, ADMIN_QUERY_MS, sql);
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, quota_override: override });
      }

      case 'set_blocked': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) {
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        const blocked = body.blocked === true;
        const upd = await queryTimeout(sql`
          UPDATE users SET is_blocked = ${blocked} WHERE id = ${uid} RETURNING id`, ADMIN_QUERY_MS, sql);
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, blocked });
      }

      case 'set_trial': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) {
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        let days: number | null = null;
        if (typeof body.days === 'number' && Number.isFinite(body.days) && body.days >= 0) {
          days = Math.floor(body.days);
        }
        if (days === null) {
          return sendJson(res, 400, { error: 'bad_days', detail: 'days — число: 0 снять, >0 продлить/назначить' });
        }
        // days=0 → снять пробный (NULL); days>0 → считаем от более поздней из
        // (текущий конец, сейчас): активный продлевается, истекший назначается заново
        const upd = await queryTimeout(sql`
          UPDATE users SET trial_ends_at = CASE
            WHEN ${days}::int <= 0 THEN NULL
            ELSE GREATEST(COALESCE(trial_ends_at, 'epoch'::timestamptz), now())
                 + make_interval(days => ${days}::int)
          END
          WHERE id = ${uid}
          RETURNING trial_ends_at`, ADMIN_QUERY_MS, sql);
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        const newEnd = (upd[0] as { trial_ends_at: Date | string | null }).trial_ends_at;
        return sendJson(res, 200, {
          ok: true,
          user_id: uid,
          trial: newEnd === null ? null : new Date(newEnd).toISOString(),
          days,
        });
      }

      default:
        return sendJson(res, 400, { error: 'bad_action' });
    }
  } catch (err) {
    dropAdminSql(sql);
    const msg = errMsg(err);
    if (msg === 'admin_timeout') return sendJson(res, 504, { error: 'admin_timeout' });
    return sendJson(res, 500, { error: 'admin_failed', detail: msg.slice(0, 200) });
  }
}
