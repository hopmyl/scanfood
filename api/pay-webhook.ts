/**
 * Vercel serverless function: /api/pay-webhook (этап 2 — оплата, ЮKassa).
 *
 * POST — HTTP-уведомления ЮKassa (payment.succeeded / payment.canceled).
 * Адрес для кабинета ЮKassa: Настройки → HTTP-уведомления →
 * https://api.scanrecipe.ru/api/pay-webhook
 *
 * Доверяем только ПЕРЕПРОВЕРКЕ: тело уведомления не подписывается, поэтому
 * делаем GET /v3/payments/{id} с shopId+секретом и работаем с проверенным
 * объектом. Поддельное уведомление с чужим id получит 404 от ЮKassa — игнор.
 *
 * Идемпотентность: payments.yk_id UNIQUE; статус pending → paid переводится
 * атомарным UPDATE … WHERE status='pending' RETURNING, и только тот вызов,
 * который забрал строку, применяет подписку к пользователю. Повторные
 * уведомления (ЮKassa шлёт их при таймауте) безопасны.
 *
 * Применение: users.plan = тариф продукта; users.paid_until продлевается от
 * текущего активного срока или от момента оплаты (см. paidUntilAfter).
 *
 * Env Vercel: DATABASE_URL, YKASSA_SECRET_KEY. SESSION_SECRET не нужен
 * (уведомления анонимные, аутентификация — перепроверкой в ЮKassa).
 *
 * Живой вебхук ЮKassa не меняется. ResultURL Robokassa —
 * GET|POST /api/pay-robokassa-result (rewrite → ?route=robokassa): проверка
 * подписи Password#2, идемпотентный unlock тех же тарифов. Ответ Robokassa —
 * текст OK{InvId}. Без секретов Robokassa этот путь отвечает 503.
 *
 * ⚠️ Файл самодостаточный: каноник логики тарифов — server/auth-core.ts,
 * каноник Robokassa — server/robokassa-core.ts. Оба продублированы ниже
 * между SYNC-маркерами (apply-sync.mjs / check-api-sync.mjs).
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

//<SYNC:robokassa-core>
import { createHash, timingSafeEqual as rkTimingSafeEqual } from 'node:crypto';

export type RobokassaHashAlgo = 'md5' | 'sha256';

export interface RobokassaReceiptItem {
  name: string;
  quantity: number;
  sum: number;
  payment_method: 'full_payment';
  payment_object: 'service';
  tax: 'none';
}

export interface RobokassaReceipt {
  items: RobokassaReceiptItem[];
}

/** Алгоритм из технастроек магазина. По умолчанию MD5, как у Robokassa. */
export function robokassaHashAlgo(raw: string | undefined | null): RobokassaHashAlgo {
  return (raw ?? '').trim().toLowerCase() === 'sha256' ? 'sha256' : 'md5';
}

export function robokassaDigest(algo: RobokassaHashAlgo, base: string): string {
  return createHash(algo).update(base, 'utf8').digest('hex');
}

/** Сравнение подписей без утечки по времени; регистр hex не важен. */
export function robokassaSignaturesMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected.trim().toLowerCase(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return rkTimingSafeEqual(a, b);
}

/**
 * PHP rawurlencode: пробел → %20, кодируются и символы !'()*~
 * (encodeURIComponent их оставляет). Нужен для Receipt в подписи.
 */
export function robokassaRawUrlEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*~]/g, (ch) => {
    return `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  });
}

/** Имя позиции чека: до 128 символов, без спецсимволов вроде длинного тире. */
export function robokassaReceiptName(description: string): string {
  const cleaned = description
    .replace(/[—–]/g, ' ')
    .replace(/[^0-9A-Za-zА-Яа-яЁё .,-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 128);
  return cleaned || 'Подписка СканРецепт';
}

/** Description платежа Robokassa: до 100 символов, без спецсимволов. */
export function robokassaPaymentDescription(description: string): string {
  return robokassaReceiptName(description).slice(0, 100);
}

/**
 * Чек НПД для Робочеки СМЗ. Одна позиция = один тариф.
 * sum — рубли; 399.00 в JSON станет 399, сумма OutSum при этом «399.00».
 */
export function buildNpdReceipt(description: string, amountKop: number): RobokassaReceipt {
  const sum = Number((amountKop / 100).toFixed(2));
  return {
    items: [
      {
        name: robokassaReceiptName(description),
        quantity: 1,
        sum,
        payment_method: 'full_payment',
        payment_object: 'service',
        tax: 'none',
      },
    ],
  };
}

export function encodeRobokassaReceipt(receipt: RobokassaReceipt): { json: string; encoded: string } {
  const json = JSON.stringify(receipt);
  return { json, encoded: robokassaRawUrlEncode(json) };
}

/** Shp_* в подпись: ключи по алфавиту, вид Shp_key=value. */
export function robokassaShpSignatureParts(params: Record<string, string>): string[] {
  return Object.keys(params)
    .filter((k) => k.startsWith('Shp_') && params[k] !== undefined)
    .sort()
    .map((k) => `${k}=${params[k]}`);
}

export function robokassaPaymentSignatureBase(opts: {
  login: string;
  outSum: string;
  invId: string;
  receiptEncoded: string;
  password1: string;
  shp?: Record<string, string>;
}): string {
  const parts = [opts.login, opts.outSum, opts.invId, opts.receiptEncoded, opts.password1];
  if (opts.shp) parts.push(...robokassaShpSignatureParts(opts.shp));
  return parts.join(':');
}

export function robokassaResultSignatureBase(opts: {
  outSum: string;
  invId: string;
  password2: string;
  shp?: Record<string, string>;
}): string {
  const parts = [opts.outSum, opts.invId, opts.password2];
  if (opts.shp) parts.push(...robokassaShpSignatureParts(opts.shp));
  return parts.join(':');
}

export function signRobokassaPayment(
  algo: RobokassaHashAlgo,
  opts: {
    login: string;
    outSum: string;
    invId: string;
    receiptEncoded: string;
    password1: string;
    shp?: Record<string, string>;
  },
): string {
  return robokassaDigest(algo, robokassaPaymentSignatureBase(opts));
}

export function signRobokassaResult(
  algo: RobokassaHashAlgo,
  opts: {
    outSum: string;
    invId: string;
    password2: string;
    shp?: Record<string, string>;
  },
): string {
  return robokassaDigest(algo, robokassaResultSignatureBase(opts));
}

/** Сумма из ResultURL: тест «399.00», бой «399.000000». */
export function robokassaOutSumMatches(outSum: string, amountKop: number): boolean {
  const paid = Number(String(outSum).replace(',', '.'));
  if (!Number.isFinite(paid)) return false;
  return Math.abs(paid - amountKop / 100) < 0.001;
}

export function robokassaPaymentId(invId: string): string {
  return `rk:${invId}`;
}

export interface RobokassaPayUrlInput {
  login: string;
  invId: string;
  outSum: string;
  description: string;
  email: string;
  receiptEncoded: string;
  signature: string;
  shp: Record<string, string>;
  isTest: boolean;
}

/**
 * Ссылка на оплату. Receipt уже URL-кодирован один раз для подписи;
 * URLSearchParams кодирует его повторно — так требует Robokassa.
 */
export function buildRobokassaPaymentUrl(input: RobokassaPayUrlInput): string {
  const q = new URLSearchParams();
  q.set('MerchantLogin', input.login);
  q.set('OutSum', input.outSum);
  q.set('InvId', input.invId);
  q.set('Description', robokassaPaymentDescription(input.description));
  q.set('Email', input.email);
  q.set('Culture', 'ru');
  q.set('Encoding', 'utf-8');
  q.set('Receipt', input.receiptEncoded);
  q.set('SignatureValue', input.signature);
  for (const key of Object.keys(input.shp).sort()) {
    q.set(key, input.shp[key]);
  }
  if (input.isTest) q.set('IsTest', '1');
  return `https://auth.robokassa.ru/Merchant/Index.aspx?${q.toString()}`;
}
//</SYNC:robokassa-core>

/* ==================== Собственная часть (уведомления) ==================== */

const SHOP_ID = process.env.YKASSA_SHOP_ID?.trim() || '1552321';
const YK_API_BASE = 'https://api.yookassa.ru/v3/payments';

function db(): postgres.Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^(postgres|postgresql):\/\//.test(url)) return null;
  return postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Req = IncomingMessage & { method?: string; body?: unknown };

/** Проверенный объект платежа из GET /v3/payments/{id} */
interface VerifiedPayment {
  id: string;
  status: string;
  paid: boolean;
  amount: { value?: string; currency?: string };
  metadata: Record<string, unknown>;
}

async function fetchVerifiedPayment(ykId: string, auth: string): Promise<VerifiedPayment | null> {
  try {
    const r = await fetch(`${YK_API_BASE}/${encodeURIComponent(ykId)}`, {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) {
      console.error('[pay-webhook] verify fetch failed:', r.status, ykId);
      return null;
    }
    return (await r.json()) as VerifiedPayment;
  } catch (e) {
    console.error('[pay-webhook] verify network error:', errMsg(e));
    return null;
  }
}

/** Применение подписки: plan + paid_until (в транзакции с блокировкой строки) */
async function applySubscription(sql: postgres.Sql, uid: string, product: PayProduct): Promise<boolean> {
  const plan = PAY_PRODUCTS[product].plan;
  try {
    await sql.begin(async (tx) => {
      const cur = await tx`
        SELECT paid_until FROM users WHERE id = ${uid} FOR UPDATE LIMIT 1`;
      if (cur.length === 0) {
        console.error(`[pay-webhook] apply: user ${uid} not found`);
        return false;
      }
      const newUntil = paidUntilAfter(product, (cur[0] as { paid_until: string | Date | null }).paid_until);
      await tx`
        UPDATE users
        SET plan = ${plan}, paid_until = ${newUntil.toISOString()}, plan_updated_at = now()
        WHERE id = ${uid}`;
      return true;
    });
    return true;
  } catch (e) {
    console.error('[pay-webhook] apply failed:', errMsg(e));
    return false;
  }
}

function isRobokassaResultRoute(req: IncomingMessage): boolean {
  const url = new URL(req.url ?? '/', 'https://localhost');
  if (url.pathname.endsWith('/api/pay-robokassa-result')) return true;
  if (url.searchParams.get('route') === 'robokassa') return true;
  const orig = req.headers['x-vercel-rewrite'];
  const origStr = Array.isArray(orig) ? orig[0] : orig;
  return typeof origStr === 'string' && origStr.includes('pay-robokassa-result');
}

function collectStringParams(source: unknown, into: Record<string, string>): void {
  if (!source) return;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('{')) {
      try {
        collectStringParams(JSON.parse(trimmed), into);
        return;
      } catch {
        /* дальше как form-urlencoded */
      }
    }
    for (const [k, v] of new URLSearchParams(trimmed)) into[k] = v;
    return;
  }
  if (typeof source === 'object') {
    for (const [k, v] of Object.entries(source as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'number') into[k] = String(v);
    }
  }
}

function robokassaResultParams(req: Req): Record<string, string> {
  const params: Record<string, string> = {};
  const url = new URL(req.url ?? '/', 'https://localhost');
  for (const [k, v] of url.searchParams) {
    if (k !== 'route') params[k] = v;
  }
  collectStringParams(req.body, params);
  return params;
}

function shpFromParams(params: Record<string, string>): Record<string, string> {
  const shp: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    if (k.startsWith('Shp_')) shp[k] = v;
  }
  return shp;
}

async function robokassaResultHandler(req: Req, res: ServerResponse): Promise<void> {
  const sendText = (status: number, text: string) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(text);
  };

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'POST') return sendText(405, 'method_not_allowed');

  const password2 = process.env.ROBOKASSA_PASSWORD2?.trim() ?? '';
  const sql = db();
  if (!sql || !password2) {
    // Robokassa повторит уведомление, пока не получит OK{InvId}
    return sendText(503, 'robokassa_not_configured');
  }

  try {
    await ensureSchema(sql);
    const params = robokassaResultParams(req);
    const outSum = params.OutSum ?? params.out_summ ?? '';
    const invId = params.InvId ?? params.InvID ?? params.inv_id ?? '';
    const signature = params.SignatureValue ?? params.crc ?? '';
    if (!outSum || !/^\d+$/.test(invId) || !signature) return sendText(400, 'bad_notification');

    const algo = robokassaHashAlgo(process.env.ROBOKASSA_HASH);
    const expected = signRobokassaResult(algo, {
      outSum,
      invId,
      password2,
      shp: shpFromParams(params),
    });
    if (!robokassaSignaturesMatch(signature, expected)) {
      console.error(`[pay-robokassa-result] bad signature inv=${invId}`);
      return sendText(400, 'bad_signature');
    }

    const ykId = robokassaPaymentId(invId);
    const productFromShp = normalizeProduct(params.Shp_product);
    const uidFromShp = typeof params.Shp_uid === 'string' && params.Shp_uid.length >= 8 ? params.Shp_uid : '';

    const existingRows = await sql`
      SELECT id, user_id, product, amount, status, yk_id
      FROM payments
      WHERE yk_id = ${ykId} OR (id = ${invId} AND yk_id IS NULL)
      LIMIT 1`;
    let row = existingRows[0] as
      | { id: string | number; user_id: string | null; product: string; amount: number; status: string; yk_id: string | null }
      | undefined;

    if (!row && uidFromShp && productFromShp && robokassaOutSumMatches(outSum, PAY_PRODUCTS[productFromShp].amountKop)) {
      await sql`
        INSERT INTO payments (user_id, yk_id, product, amount, status)
        VALUES (${uidFromShp}, ${ykId}, ${productFromShp}, ${PAY_PRODUCTS[productFromShp].amountKop}, 'pending')`
        .catch((e: unknown) => console.error('[pay-robokassa-result] recover insert error:', errMsg(e)));
      const recovered = await sql`
        SELECT id, user_id, product, amount, status, yk_id FROM payments WHERE yk_id = ${ykId} LIMIT 1`;
      row = recovered[0] as
        | { id: string | number; user_id: string | null; product: string; amount: number; status: string; yk_id: string | null }
        | undefined;
    }

    if (!row) {
      console.error(`[pay-robokassa-result] payment not found inv=${invId}`);
      return sendText(404, 'payment_not_found');
    }

    const product = normalizeProduct(row.product);
    const uid = row.user_id ?? '';
    if (!product || !uid) {
      console.error(`[pay-robokassa-result] bad row inv=${invId}`);
      return sendText(400, 'bad_payment');
    }
    if (uidFromShp && uidFromShp !== uid) {
      console.error(`[pay-robokassa-result] uid mismatch inv=${invId}`);
      return sendText(400, 'uid_mismatch');
    }
    if (productFromShp && productFromShp !== product) {
      console.error(`[pay-robokassa-result] product mismatch inv=${invId}`);
      return sendText(400, 'product_mismatch');
    }
    if (!robokassaOutSumMatches(outSum, row.amount) || !robokassaOutSumMatches(outSum, PAY_PRODUCTS[product].amountKop)) {
      console.error(`[pay-robokassa-result] amount mismatch inv=${invId} out=${outSum}`);
      return sendText(400, 'amount_mismatch');
    }

    if (row.status === 'paid') {
      return sendText(200, `OK${invId}`);
    }

    const claimed = await sql`
      UPDATE payments SET status = 'paid', yk_id = ${ykId}, updated_at = now()
      WHERE id = ${row.id} AND status = 'pending'
      RETURNING id`;

    if (claimed.length > 0) {
      const ok = await applySubscription(sql, uid, product);
      console.log(`[pay-robokassa-result] paid inv=${invId} uid=${uid} product=${product} applied=${ok}`);
      if (!ok) return sendText(500, 'apply_failed');
      return sendText(200, `OK${invId}`);
    }

    const again = await sql`SELECT status FROM payments WHERE id = ${row.id} LIMIT 1`;
    const status = (again[0] as { status: string } | undefined)?.status;
    if (status === 'paid') return sendText(200, `OK${invId}`);

    console.error(`[pay-robokassa-result] unexpected status ${status} inv=${invId}`);
    return sendText(409, 'unexpected_status');
  } catch (err) {
    console.error('[pay-robokassa-result] error:', errMsg(err));
    return sendText(500, 'webhook_failed');
  } finally {
    sql.end();
  }
}

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
  if (isRobokassaResultRoute(req)) return robokassaResultHandler(req, res);

  const sendJson = (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(data));
  };

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' });

  const secretKey = process.env.YKASSA_SECRET_KEY?.trim() ?? '';
  const sql = db();
  if (!sql || !secretKey) {
    // ЮKassa будет повторять уведомления, пока не получит 2xx — честно вернём 503
    return sendJson(503, { error: 'billing_not_configured' });
  }
  const auth = `Basic ${Buffer.from(`${SHOP_ID}:${secretKey}`).toString('base64')}`;

  try {
    await ensureSchema(sql);

    let body: Record<string, unknown>;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body ?? {}) as Record<string, unknown>);
    } catch {
      return sendJson(400, { error: 'bad_json' });
    }

    const event = typeof body.event === 'string' ? body.event : '';
    const object = (body.object ?? {}) as { id?: unknown; status?: unknown };
    const ykId = typeof object.id === 'string' && object.id.length >= 8 ? object.id : '';
    if (!ykId) return sendJson(400, { error: 'bad_notification' });

    // Подтверждаем получение только перепроверенным платежом
    const payment = await fetchVerifiedPayment(ykId, auth);
    if (!payment) {
      // Поддельное уведомление или временная ошибка ЮKassa: для 404 — нет смысла
      // повторять, для сетевых ошибок — 503 (ЮKassa повторит).
      return sendJson(200, { ok: false, reason: 'verify_failed' });
    }

    if (event === 'payment.canceled') {
      await sql`
        UPDATE payments SET status = 'canceled', updated_at = now()
        WHERE yk_id = ${ykId} AND status = 'pending'`;
      console.log(`[pay-webhook] canceled yk=${ykId}`);
      return sendJson(200, { ok: true });
    }

    if (event !== 'payment.succeeded' || payment.status !== 'succeeded' || payment.paid !== true) {
      // pending и прочее — ничего не делаем
      return sendJson(200, { ok: true, ignored: event || payment.status });
    }

    const uid = typeof payment.metadata?.uid === 'string' ? payment.metadata.uid : '';
    const product = normalizeProduct(payment.metadata?.product);
    if (!uid || !product) {
      console.error(`[pay-webhook] bad metadata yk=${ykId}`, JSON.stringify(payment.metadata ?? {}));
      return sendJson(200, { ok: false, reason: 'bad_metadata' });
    }

    // Защита от расхождения суммы (метаданные проверены ЮKassa, но сверим цены)
    const paidRub = Number(payment.amount?.value ?? 0);
    const expectedRub = PAY_PRODUCTS[product].amountKop / 100;
    if (!(Math.abs(paidRub - expectedRub) < 0.001)) {
      console.error(`[pay-webhook] amount mismatch yk=${ykId}: ${paidRub} != ${expectedRub}`);
      return sendJson(200, { ok: false, reason: 'amount_mismatch' });
    }

    // Атомарный перевод pending → paid: применяет подписку тот вызов,
    // который забрал строку; остальные — просто 200 (идемпотентно).
    const claimed = await sql`
      UPDATE payments SET status = 'paid', updated_at = now()
      WHERE yk_id = ${ykId} AND status = 'pending'
      RETURNING id`;

    if (claimed.length > 0) {
      const ok = await applySubscription(sql, uid, product);
      console.log(`[pay-webhook] succeeded yk=${ykId} uid=${uid} product=${product} applied=${ok}`);
      return sendJson(200, { ok: ok });
    }

    const existing = await sql`
      SELECT status, user_id FROM payments WHERE yk_id = ${ykId} LIMIT 1`;
    const row = existing[0] as { status: string; user_id: string | null } | undefined;

    if (row && row.status === 'paid') {
      // Уже применено предыдущим уведомлением — больше ничего не делаем
      return sendJson(200, { ok: true, duplicate: true });
    }

    if (!row) {
      // Записи нет (вставка в /api/pay не успела/упала): восстанавливаем из
      // проверенных данных и применяем подписку
      await sql`
        INSERT INTO payments (user_id, yk_id, product, amount, status)
        VALUES (${uid}, ${ykId}, ${product}, ${PAY_PRODUCTS[product].amountKop}, 'paid')`
        .catch((e: unknown) => console.error('[pay-webhook] recover insert error:', errMsg(e)));
      const ok = await applySubscription(sql, uid, product);
      console.log(`[pay-webhook] recovered yk=${ykId} uid=${uid} product=${product} applied=${ok}`);
      return sendJson(200, { ok: ok, recovered: true });
    }

    // canceled → succeeded и прочие аномалии: не применяем, но отвечаем 200
    console.error(`[pay-webhook] unexpected status ${row.status} yk=${ykId}`);
    return sendJson(200, { ok: false, reason: 'unexpected_status' });
  } catch (err) {
    console.error('[pay-webhook] error:', errMsg(err));
    return sendJson(500, { error: 'webhook_failed', detail: errMsg(err).slice(0, 200) });
  } finally {
    sql.end();
  }
}
