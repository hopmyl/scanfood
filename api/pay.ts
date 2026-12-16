/**
 * Vercel serverless function: /api/pay (этап 2 — оплата, ЮKassa).
 *
 * POST /api/pay { product: 'pro_month'|'pro_year'|'family_month'|'family_year' }
 *      + Bearer → создаёт платёж в ЮKassa (confirmation redirect) и возвращает
 *      { confirmationUrl } — фронт перенаправляет пользователя на оплату.
 *
 * После успешной оплаты ЮKassa шлёт уведомление на /api/pay-webhook (см. там):
 * включается тариф users.plan и продлевается users.paid_until.
 *
 * Чеки НПД: владелец — самозанятый (НПД, онлайн-кассы 54-ФЗ в ЮKassa нет),
 * поэтому receipt по умолчанию НЕ передаётся: с чеком ЮKassa отвечала
 * 400 invalid_request — Invalid request parameter: receipt.items[0].vat_code
 * (создание платежа падало целиком, 2026-12-07). Чек регистрируется в
 * «Мой налог» со стороны ЮKassa. Если позже понадобится чек 54-ФЗ (ИП/касса) —
 * включить env YKASSA_SEND_RECEIPT=true: тогда receipt уйдёт с vat_code: 1
 * (integer — строка невалидна; 1 = «без НДС»).
 *
 * Env Vercel: DATABASE_URL, SESSION_SECRET (как у api/auth.ts),
 * YKASSA_SECRET_KEY (секретный ключ магазина ЮKassa). shopId зашит дефолтом
 * (1552321, см. письмо ЮKassa от 2026-12-04), переопределяется YKASSA_SHOP_ID.
 *
 * Живой чекаут остаётся ЮKassa: этот обработчик на /api/pay Robokassa не
 * включает. Отдельный URL POST /api/pay-robokassa (rewrite → ?route=robokassa)
 * создаёт платёж Robokassa с Receipt для Робочеки СМЗ. Без ROBOKASSA_LOGIN /
 * PASSWORD1 / PASSWORD2 новый путь отвечает 503, ЮKassa продолжает работать.
 * Лимит Hobby — 12 функций, поэтому отдельный api/pay-robokassa.ts не заводим.
 *
 * ⚠️ Файл самодостаточный: каноник логики тарифов — server/auth-core.ts,
 * каноник Robokassa — server/robokassa-core.ts. Оба продублированы ниже
 * между SYNC-маркерами (apply-sync.mjs / check-api-sync.mjs).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import postgres from 'postgres';
import { randomUUID } from 'node:crypto';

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

/* ==================== Собственная часть (создание платежа) ==================== */

const SHOP_ID = process.env.YKASSA_SHOP_ID?.trim() || '1552321';
const YK_API = 'https://api.yookassa.ru/v3/payments';
/** Возврат после оплаты: фронт покажет баннер и обновит квоту */
const RETURN_URL = 'https://scanrecipe.ru/pro?pay=done';

/** Всплеск создания платежей с одного IP (защита от флуда API ЮKassa) */
const PAY_BURST = { max: 6, windowMs: 5 * 60_000 } as const;

/** Подключение на вызов (serverless: max 1, короткий idle) */
function db(): postgres.Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^(postgres|postgresql):\/\//.test(url)) return null;
  return postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
}

/**
 * Строгий CORS (запрос владельца 2026-12-06): ACAO ставится только для
 * собственных доменов СканРецепт. У чужих origin заголовка нет — браузер
 * блокирует ответ; запросы без Origin (curl, мониторинг, вебхуки) CORS не
 * касается и продолжают работать. Вариация Origin учитывается кэшами (Vary).
 */
const ALLOWED_ORIGINS = new Set([
  'https://scanrecipe.ru',
  'https://www.scanrecipe.ru',
  'https://scanrecipe.online', // зеркало (deploy-online.sh)
]);

function setCors(res: ServerResponse, origin: string | undefined): void {
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Req = IncomingMessage & { method?: string; body?: unknown };

interface PayUserRow {
  id: string;
  email: string;
  is_blocked: boolean;
}

/** Публичный /api/pay-robokassa приходит сюда через rewrite ?route=robokassa. */
function isRobokassaCreateRoute(req: IncomingMessage): boolean {
  const url = new URL(req.url ?? '/', 'https://localhost');
  if (url.pathname.endsWith('/api/pay-robokassa')) return true;
  if (url.searchParams.get('route') === 'robokassa') return true;
  const orig = req.headers['x-vercel-rewrite'];
  const origStr = Array.isArray(orig) ? orig[0] : orig;
  return typeof origStr === 'string' && origStr.includes('/api/pay-robokassa') && !origStr.includes('result');
}

async function robokassaCreateHandler(req: Req, res: ServerResponse): Promise<void> {
  const sendJson = (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    setCors(res, req.headers.origin);
    res.end(JSON.stringify(data));
  };

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    setCors(res, req.headers.origin);
    res.end();
    return;
  }
  if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' });

  const secret = process.env.SESSION_SECRET?.trim() ?? '';
  const login = process.env.ROBOKASSA_LOGIN?.trim() ?? '';
  const password1 = process.env.ROBOKASSA_PASSWORD1?.trim() ?? '';
  const password2 = process.env.ROBOKASSA_PASSWORD2?.trim() ?? '';
  const sql = db();
  if (!sql) return sendJson(503, { error: 'db_not_configured' });
  if (!secret || secret.length < 32) {
    await sql.end();
    return sendJson(503, { error: 'session_secret_not_set' });
  }
  // Fail closed: без полной тройки секретов платёж не создаём и Result не примем.
  if (!login || !password1 || !password2) {
    await sql.end();
    return sendJson(503, {
      error: 'robokassa_not_configured',
      detail: 'Robokassa ещё не настроена на сервере',
    });
  }

  const ipHash = hashIp(clientIp(req.headers), secret);
  if (rateLimited(`pay-rk:${ipHash}`, PAY_BURST.max, PAY_BURST.windowMs)) {
    await sql.end();
    return sendJson(429, { error: 'rate_limited', detail: 'слишком много попыток — подождите несколько минут' });
  }

  try {
    await ensureSchema(sql);

    const token = bearerFromHeader(req.headers.authorization);
    if (!token) return sendJson(401, { error: 'no_token' });
    const uid = verifyToken(token, secret);
    if (!uid) return sendJson(401, { error: 'bad_token' });

    let body: Record<string, unknown>;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body ?? {}) as Record<string, unknown>);
    } catch {
      return sendJson(400, { error: 'bad_json' });
    }
    const product = normalizeProduct(body.product);
    if (!product) {
      return sendJson(400, { error: 'bad_product', detail: 'тариф недоступен — обновите страницу и выберите снова' });
    }

    const rows = await sql`
      SELECT id, email, is_blocked FROM users WHERE id = ${uid} LIMIT 1`;
    const u = rows[0] as PayUserRow | undefined;
    if (!u) return sendJson(401, { error: 'user_not_found' });
    if (u.is_blocked) return sendJson(403, { error: 'blocked' });

    const email = normalizeEmail(u.email);
    if (!email) {
      return sendJson(400, {
        error: 'email_required',
        detail: 'для чека нужен email аккаунта — Robokassa отправит чек НПД на эту почту',
      });
    }

    const info = PAY_PRODUCTS[product];
    const outSum = (info.amountKop / 100).toFixed(2);
    const inserted = await sql`
      INSERT INTO payments (user_id, yk_id, product, amount, status)
      VALUES (${u.id}, NULL, ${product}, ${info.amountKop}, 'pending')
      RETURNING id`;
    const invNum = (inserted[0] as { id: string | number } | undefined)?.id;
    if (invNum === undefined || invNum === null) {
      return sendJson(500, { error: 'pay_failed', detail: 'не удалось сохранить платёж' });
    }
    const invId = String(invNum);
    await sql`UPDATE payments SET yk_id = ${robokassaPaymentId(invId)}, updated_at = now() WHERE id = ${invNum}`;

    const receipt = buildNpdReceipt(info.description, info.amountKop);
    const { encoded } = encodeRobokassaReceipt(receipt);
    const shp = { Shp_product: product, Shp_uid: u.id };
    const algo = robokassaHashAlgo(process.env.ROBOKASSA_HASH);
    const signature = signRobokassaPayment(algo, {
      login,
      outSum,
      invId,
      receiptEncoded: encoded,
      password1,
      shp,
    });
    const confirmationUrl = buildRobokassaPaymentUrl({
      login,
      invId,
      outSum,
      description: info.description,
      email,
      receiptEncoded: encoded,
      signature,
      shp,
      isTest: process.env.ROBOKASSA_IS_TEST === '1' || process.env.ROBOKASSA_IS_TEST === 'true',
    });

    console.log(`[pay-robokassa] created uid=${u.id} product=${product} inv=${invId}`);
    return sendJson(200, { confirmationUrl, provider: 'robokassa' });
  } catch (err) {
    return sendJson(500, { error: 'pay_failed', detail: errMsg(err).slice(0, 200) });
  } finally {
    sql.end();
  }
}

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
  if (isRobokassaCreateRoute(req)) return robokassaCreateHandler(req, res);

  const sendJson = (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    setCors(res, req.headers.origin);
    res.end(JSON.stringify(data));
  };

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    setCors(res, req.headers.origin);
    res.end();
    return;
  }
  if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' });

  const secret = process.env.SESSION_SECRET?.trim() ?? '';
  const secretKey = process.env.YKASSA_SECRET_KEY?.trim() ?? '';
  const sql = db();
  if (!sql) return sendJson(503, { error: 'db_not_configured' });
  if (!secret || secret.length < 32) return sendJson(503, { error: 'session_secret_not_set' });
  if (!secretKey) {
    return sendJson(503, {
      error: 'billing_not_configured',
      detail: 'оплата ещё настраивается на сервере — скоро заработает',
    });
  }

  const ipHash = hashIp(clientIp(req.headers), secret);
  if (rateLimited(`pay:${ipHash}`, PAY_BURST.max, PAY_BURST.windowMs)) {
    return sendJson(429, { error: 'rate_limited', detail: 'слишком много попыток — подождите несколько минут' });
  }

  try {
    await ensureSchema(sql);

    const token = bearerFromHeader(req.headers.authorization);
    if (!token) return sendJson(401, { error: 'no_token' });
    const uid = verifyToken(token, secret);
    if (!uid) return sendJson(401, { error: 'bad_token' });

    let body: Record<string, unknown>;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body ?? {}) as Record<string, unknown>);
    } catch {
      return sendJson(400, { error: 'bad_json' });
    }
    const product = normalizeProduct(body.product);
    if (!product) {
      return sendJson(400, { error: 'bad_product', detail: 'тариф недоступен — обновите страницу и выберите снова' });
    }

    const rows = await sql`
      SELECT id, email, is_blocked FROM users WHERE id = ${uid} LIMIT 1`;
    const u = rows[0] as PayUserRow | undefined;
    if (!u) return sendJson(401, { error: 'user_not_found' });
    if (u.is_blocked) return sendJson(403, { error: 'blocked' });

    const info = PAY_PRODUCTS[product];
    const amountValue = (info.amountKop / 100).toFixed(2);

    // Тело платежа: только базовые поля. receipt НЕ передаём — владелец
    // самозанятый (НПД): ЮKassa отвечала 400 invalid_request
    // receipt.items[0].vat_code. Для будущего ИП/кассы: YKASSA_SEND_RECEIPT=true
    // (vat_code — строго integer, строка тоже даёт 400).
    const paymentBody: Record<string, unknown> = {
      amount: { value: amountValue, currency: 'RUB' },
      capture: true, // одностадийный платёж — списание сразу
      confirmation: { type: 'redirect', return_url: RETURN_URL },
      description: info.description,
      metadata: { uid: u.id, product },
    };

    // Чек 54-ФЗ — только по явному флагу (ИП/ООО с кассой). Нужен email
    // покупателя; vat_code: 1 — integer (строка невалидна для API).
    if (process.env.YKASSA_SEND_RECEIPT === 'true') {
      if (u.email) {
        paymentBody.receipt = {
          customer: { email: u.email },
          items: [
            {
              description: info.description,
              quantity: '1.00',
              amount: { value: amountValue, currency: 'RUB' },
              payment_mode: 'full_payment',
              payment_subject: 'service',
              vat_code: 1,
            },
          ],
        };
      } else {
        console.warn('[pay] YKASSA_SEND_RECEIPT=true, но у пользователя нет email — чек пропущен');
      }
    }

    let ykRes: Response;
    try {
      ykRes = await fetch(YK_API, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${Buffer.from(`${SHOP_ID}:${secretKey}`).toString('base64')}`,
          'Idempotence-Key': randomUUID(),
        },
        body: JSON.stringify(paymentBody),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      console.error('[pay] yookassa network error:', errMsg(e));
      return sendJson(502, { error: 'yookassa_failed', detail: 'платёжный сервис не ответил — попробуйте ещё раз' });
    }

    const ykJson = (await ykRes.json().catch(() => ({}))) as {
      id?: string;
      confirmation?: { confirmation_url?: string };
      description?: string;
    };
    if (!ykRes.ok) {
      console.error('[pay] yookassa error:', ykRes.status, JSON.stringify(ykJson).slice(0, 400));
      return sendJson(502, {
        error: 'yookassa_failed',
        detail: 'платёжный сервис отклонил запрос — попробуйте позже или напишите нам',
      });
    }
    const confirmationUrl = ykJson.confirmation?.confirmation_url;
    if (!ykJson.id || !confirmationUrl) {
      console.error('[pay] yookassa no confirmation_url:', ykRes.status, JSON.stringify(ykJson).slice(0, 400));
      return sendJson(502, { error: 'yookassa_failed', detail: 'не получили ссылку на оплату — попробуйте ещё раз' });
    }

    // Запись платежа: если вставка упадёт — webhook восстановит её из
    // проверенных данных ЮKassa (INSERT при отсутствии yk_id).
    await sql`
      INSERT INTO payments (user_id, yk_id, product, amount, status)
      VALUES (${u.id}, ${ykJson.id}, ${product}, ${info.amountKop}, 'pending')`
      .catch((e: unknown) => console.error('[pay] insert payments error:', errMsg(e)));

    console.log(`[pay] created uid=${u.id} product=${product} yk=${ykJson.id}`);
    return sendJson(200, { confirmationUrl });
  } catch (err) {
    return sendJson(500, { error: 'pay_failed', detail: errMsg(err).slice(0, 200) });
  } finally {
    sql.end();
  }
}
