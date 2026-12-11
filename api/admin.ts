/**
 * Vercel serverless function: /api/admin (+ alias /admin через vercel.json
 * rewrite) — панель администратора СканРецепт, этап 1.
 *
 * GET  /admin          → HTML-панель (ввести пароль админа, хранится в localStorage)
 * POST /api/admin      → { action, … } + заголовок x-admin-password
 *   action: 'list'            → { users: [{id, email, plan, used, limit, trial, …}] }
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
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 24px; background: #f4f4f2; color: #1c1c1a; }
  main { max-width: 1080px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .sub { color: #777; margin: 0 0 20px; font-size: 13px; }
  .bar { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
  input, select, button { font: inherit; padding: 8px 10px; border: 1px solid #ccc; border-radius: 8px; background: #fff; }
  button { cursor: pointer; background: #2e6f4e; color: #fff; border: none; }
  button.ghost { background: transparent; color: inherit; border: 1px solid #ccc; }
  table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 10px; overflow: hidden; box-shadow: 0 1px 3px rgb(0 0 0 / .1); }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #eee; font-size: 13px; vertical-align: middle; }
  th { background: #fafafa; font-weight: 600; white-space: nowrap; }
  td input[type=number] { width: 70px; }
  .mono { font-family: ui-monospace, monospace; font-size: 11px; color: #777; }
  .bad { color: #b3261e; font-weight: 600; }
  .ok { color: #2e6f4e; font-weight: 600; }
  .msg { margin: 12px 0; font-size: 13px; min-height: 18px; }
  @media (prefers-color-scheme: dark) {
    body { background: #161614; color: #e6e6e1; }
    input, select, table { background: #22221f; color: inherit; border-color: #444; }
    th { background: #26261f; } td { border-color: #333; } .mono, .sub { color: #999; }
  }
</style>
</head>
<body>
<main>
  <h1>СканРецепт — админка</h1>
  <p class="sub">Этап 1: пользователи, тарифы, недельные квоты, пробный ПРО (7 дней при регистрации). Окно сканов — Пн 00:00 МСК.</p>
  <div class="bar">
    <input id="pw" type="password" placeholder="пароль админа" style="min-width: 220px">
    <button id="load">Загрузить</button>
    <button id="savepw" class="ghost">Запомнить пароль</button>
    <button id="forget" class="ghost">Забыть пароль</button>
  </div>
  <div id="msg" class="msg"></div>
  <div id="tbl"></div>
</main>
<script>
(function () {
  var PW_KEY = 'sr_admin_pw';
  var pwEl = document.getElementById('pw');
  var msgEl = document.getElementById('msg');
  var tblEl = document.getElementById('tbl');
  pwEl.value = localStorage.getItem(PW_KEY) || '';

  function say(text, bad) {
    msgEl.textContent = text || '';
    msgEl.className = 'msg' + (bad ? ' bad' : '');
  }

  function api(action, extra) {
    var body = Object.assign({ action: action }, extra || {});
    return fetch('/api/admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-password': pwEl.value },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return { error: 'bad_response' }; }).then(function (j) {
        return { status: r.status, json: j };
      });
    });
  }

  function render(users) {
    if (!users.length) { tblEl.innerHTML = '<p>Пока нет зарегистрированных пользователей.</p>'; return; }
    var rows = users.map(function (u) {
      var id = '<span class="mono">' + u.id.slice(0, 8) + '</span>';
      var email = '<b>' + u.email.replace(/</g, '&lt;') + '</b>';
      var planSel = '<select data-act="plan" data-id="' + u.id + '">' +
        ['lite', 'pro', 'family'].map(function (p) {
          return '<option value="' + p + '"' + (u.plan === p ? ' selected' : '') + '>' +
            ({ lite: 'Лайт', pro: 'PRO', family: 'Семья' })[p] + '</option>';
        }).join('') + '</select>';
      if (u.eff_plan && u.eff_plan !== u.plan) {
        planSel += '<div class="mono" style="color:#2e6f4e">факт: ' +
          ({ lite: 'Лайт', pro: 'PRO', family: 'Семья' })[u.eff_plan] + '</div>';
      }
      var trialCell;
      if (u.trial) {
        var d = new Date(u.trial);
        var txt = 'до ' + d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
        if (u.trial_active) {
          txt += ' · ' + (u.trial_days_left <= 0 ? 'посл. день' : u.trial_days_left + ' дн');
          trialCell = '<span class="ok">' + txt + '</span>';
        } else {
          trialCell = '<span style="color:#999">' + txt + ' (истёк)</span>';
        }
        trialCell +=
          ' <button class="ghost" data-act="trial" data-id="' + u.id + '" data-val="7" title="Добавить 7 дней пробного ПРО">+7д</button>' +
          ' <button class="ghost" data-act="trial" data-id="' + u.id + '" data-val="0" title="Снять пробный ПРО">снять</button>';
      } else {
        trialCell = '<button class="ghost" data-act="trial" data-id="' + u.id + '" data-val="7" title="Включить пробный ПРО на 7 дней">+7д</button>';
      }
      var quota = u.used + ' / ' + u.limit;
      if (u.override !== null && u.override !== undefined) quota += ' (оврайд: ' + u.override + ')';
      var overrideInput = '<input type="number" min="0" data-act="quota" data-id="' + u.id + '" value="' +
        (u.override === null || u.override === undefined ? '' : u.override) + '" placeholder="тариф">';
      var blocked = '<button class="ghost" data-act="blocked" data-id="' + u.id + '" data-val="' + (!u.blocked) + '">' +
        (u.blocked ? 'Разблокировать' : 'Блокировать') + '</button>';
      var status = u.blocked ? '<span class="bad">блок</span>' : (u.left > 0 ? '<span class="ok">ок</span>' : 'лимит');
      return '<tr><td>' + email + '</td><td>' + id + '</td><td>' + planSel + '</td><td>' + trialCell + '</td><td>' + quota + '</td>' +
        '<td>' + overrideInput + '</td><td>' + status + '</td><td class="mono">' + (u.created || '') + '</td><td>' + blocked + '</td></tr>';
    }).join('');
    tblEl.innerHTML = '<table><thead><tr><th>Email</th><th>ID</th><th>Тариф</th><th>Пробный ПРО</th><th>Неделя (МСК)</th>' +
      '<th>Оверрайд</th><th>Статус</th><th>Создан (UTC)</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>';

    tblEl.querySelectorAll('select[data-act=plan]').forEach(function (el) {
      el.addEventListener('change', function () {
        api('set_plan', { user_id: el.getAttribute('data-id'), plan: el.value }).then(after);
      });
    });
    tblEl.querySelectorAll('input[data-act=quota]').forEach(function (el) {
      el.addEventListener('change', function () {
        var v = el.value.trim();
        api('set_quota', { user_id: el.getAttribute('data-id'), quota: v === '' ? null : Number(v) }).then(after);
      });
    });
    tblEl.querySelectorAll('button[data-act=trial]').forEach(function (el) {
      el.addEventListener('click', function () {
        api('set_trial', { user_id: el.getAttribute('data-id'), days: Number(el.getAttribute('data-val')) }).then(after);
      });
    });
    tblEl.querySelectorAll('button[data-act=blocked]').forEach(function (el) {
      el.addEventListener('click', function () {
        api('set_blocked', { user_id: el.getAttribute('data-id'), blocked: el.getAttribute('data-val') === 'true' }).then(after);
      });
    });
  }

  function after(res) {
    if (res.status !== 200 || res.json.error) { say('Ошибка: ' + (res.json.error || res.status), true); return; }
    if (res.json.users) render(res.json.users);
    say('Готово, ' + new Date().toLocaleTimeString('ru-RU'));
  }

  function load() {
    api('list').then(function (res) {
      if (res.status === 401 || res.status === 403) return say('Неверный пароль админа', true);
      if (res.json.error === 'admin_not_configured') return say('ADMIN_PASSWORD не задан в env Vercel', true);
      if (res.json.error === 'db_not_configured') return say('DATABASE_URL не задан в env Vercel', true);
      after(res);
    }).catch(function (e) { say('Сеть: ' + e.message, true); });
  }

  document.getElementById('load').addEventListener('click', load);
  document.getElementById('savepw').addEventListener('click', function () {
    localStorage.setItem(PW_KEY, pwEl.value); say('Пароль сохранён в этом браузере');
  });
  document.getElementById('forget').addEventListener('click', function () {
    localStorage.removeItem(PW_KEY); pwEl.value = ''; say('Пароль забыт');
  });
  pwEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') load(); });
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

  const sql = db();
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
      await ensureSchema(sql);
      const winIso = new Date(Date.now() - ADMIN_BURST.windowMs).toISOString();
      const g = await sql`
        INSERT INTO admin_guard (ip_hash, failed, last_at)
        VALUES (${ipHash}, 1, now())
        ON CONFLICT (ip_hash) DO UPDATE SET
          failed = CASE WHEN admin_guard.last_at < ${winIso} THEN 1 ELSE admin_guard.failed + 1 END,
          last_at = now()
        RETURNING failed`;
      const failed = Number((g[0] as { failed: number } | undefined)?.failed ?? 1);
      if (failed > ADMIN_BURST.max) {
        sql.end();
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
    await sql`DELETE FROM admin_guard WHERE ip_hash = ${ipHashOk}`;
  } catch {
    /* не критично */
  }

  let body: { action?: unknown; user_id?: unknown; plan?: unknown; quota?: unknown; blocked?: unknown; days?: unknown; months?: unknown };
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body ?? {}) as typeof body);
  } catch {
    sql.end();
    return sendJson(res, 400, { error: 'bad_json' });
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  try {
    await ensureSchema(sql);
    switch (body.action) {
      case 'list': {
        const week = mskWeekStart();
        const rows = await sql`
          SELECT u.id, u.email, u.plan, u.quota_override, u.is_blocked, u.created_at, u.trial_ends_at, u.paid_until,
                 COALESCE(s.count, 0) AS used
          FROM users u
          LEFT JOIN scan_usage s ON s.user_id = u.id AND s.week_start = ${week}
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
        }>).map((u) => {
          const basePlan = normalizePlan(u.plan);
          // Этап 2: платный тариф учитывает срок (paid_until), затем пробный
          const paidPlan = !paidPlanActive(basePlan, u.paid_until) ? 'lite' : basePlan;
          const effPlan = effectivePlan(paidPlan, u.trial_ends_at);
          const limit = effectiveQuota(effPlan, u.quota_override);
          const trial = trialDate(u.trial_ends_at);
          const paid = trialDate(u.paid_until);
          const nowMs = Date.now();
          return {
            id: u.id,
            email: u.email,
            plan: basePlan,
            eff_plan: effPlan,
            paid_until: paid === null ? null : paid.toISOString(),
            paid_active: paid !== null && paid.getTime() > nowMs,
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
        sql.end();
        return sendJson(res, 200, { users, weekStart: week });
      }

      case 'set_plan': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        const plan = normalizePlan(body.plan);
        if (!uid) {
          sql.end();
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        // Этап 2: у платного тарифа есть срок — ручной оверрайд админа ставит
        // paid_until на `months` месяцев (по умолчанию 1); Лайт гасит срок.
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
        sql.end();
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, plan, months });
      }

      case 'set_quota': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) {
          sql.end();
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        let override: number | null = null;
        if (typeof body.quota === 'number' && Number.isFinite(body.quota) && body.quota >= 0) {
          override = Math.floor(body.quota);
        } else if (body.quota !== null && body.quota !== undefined && body.quota !== '') {
          sql.end();
          return sendJson(res, 400, { error: 'bad_quota' });
        }
        const upd = await sql`
          UPDATE users SET quota_override = ${override} WHERE id = ${uid} RETURNING id`;
        sql.end();
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, quota_override: override });
      }

      case 'set_blocked': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) {
          sql.end();
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        const blocked = body.blocked === true;
        const upd = await sql`
          UPDATE users SET is_blocked = ${blocked} WHERE id = ${uid} RETURNING id`;
        sql.end();
        if (upd.length === 0) return sendJson(res, 404, { error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user_id: uid, blocked });
      }

      case 'set_trial': {
        const uid = typeof body.user_id === 'string' && UUID_RE.test(body.user_id) ? body.user_id : null;
        if (!uid) {
          sql.end();
          return sendJson(res, 400, { error: 'bad_user_id' });
        }
        let days: number | null = null;
        if (typeof body.days === 'number' && Number.isFinite(body.days) && body.days >= 0) {
          days = Math.floor(body.days);
        }
        if (days === null) {
          sql.end();
          return sendJson(res, 400, { error: 'bad_days', detail: 'days — число: 0 снять, >0 продлить/назначить' });
        }
        // days=0 → снять пробный (NULL); days>0 → считаем от более поздней из
        // (текущий конец, сейчас): активный продлевается, истекший назначается заново
        const upd = await sql`
          UPDATE users SET trial_ends_at = CASE
            WHEN ${days}::int <= 0 THEN NULL
            ELSE GREATEST(COALESCE(trial_ends_at, 'epoch'::timestamptz), now())
                 + make_interval(days => ${days}::int)
          END
          WHERE id = ${uid}
          RETURNING trial_ends_at`;
        sql.end();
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
        sql.end();
        return sendJson(res, 400, { error: 'bad_action' });
    }
  } catch (err) {
    sql.end().catch(() => {});
    return sendJson(res, 500, { error: 'admin_failed', detail: errMsg(err).slice(0, 200) });
  }
}
