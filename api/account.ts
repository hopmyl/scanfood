/**
 * Vercel serverless function: /api/account (личный кабинет, этап 3).
 *
 * GET  /api/account → Bearer → кабинет целиком:
 *      { user: {id, email, provider, createdAt}, quota, notif, family }
 * POST /api/account → { action, ... }, все действия требуют Bearer:
 *      password-change { currentPassword, newPassword } — только email-аккаунт
 *      delete          { password? | confirm? }        — удаление аккаунта (152-ФЗ)
 *      notif           { settings: {pantry, shopping, pro} }
 *      family-invite   {}              — владелец PRO Семья: новый одноразовый код
 *      family-join     { code }        — вступить в семью по коду приглашения
 *      family-leave    {}              — выйти из семьи (участник)
 *      family-remove   { userId }      — владелец удаляет участника
 *
 * Семья: модель — family (владелец) + family_members (до 4 приглашённых) +
 * family_invites (одноразовый код на 7 дней). Лимиты сканов участников
 * включаются в scan.ts при запуске оплат (этап 2); модель данных готова.
 *
 * ⚠️ Файл самодостаточный: никаких относительных импортов (../server/…) —
 * каноник логики живёт в server/auth-core.ts и продублирован ниже между
 * SYNC-маркерами; после правок запускай apply-sync.mjs + check-api-sync.mjs.
 *
 * Env Vercel: DATABASE_URL, SESSION_SECRET (как у api/auth.ts).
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

/* ==================== Собственная часть (кабинет) ==================== */

interface AccountUserRow {
  id: string;
  email: string;
  plan: string;
  provider: string;
  password_hash: string;
  password_salt: string;
  quota_override: number | null;
  is_blocked: boolean;
  trial_ends_at: string | Date | null;
  paid_until: string | Date | null;
  created_at: string | Date;
  notif_settings: unknown;
  failed_count?: number | null;
  failed_until?: string | Date | null;
}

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

/**
 * Платный тариф пользователя с учётом срока оплаты и семьи (этап 2):
 * истёкшая подписка падает в Лайт; участник семьи с активной подпиской
 * владельца получает «family». Дублируется в auth.ts / auth-exchange.ts /
 * scan.ts (api-функции самодостаточные).
 */
async function effBasePlan(
  sql: postgres.Sql,
  uid: string,
  dbPlan: string,
  paidUntil: string | Date | null | undefined,
): Promise<Plan> {
  let p = normalizePlan(dbPlan);
  if (!paidPlanActive(p, paidUntil)) p = 'lite';
  if (p !== 'family') {
    const fam = await sql`
      SELECT 1 FROM family_members fm
      JOIN family f ON f.id = fm.family_id
      JOIN users o ON o.id = f.owner_id
      WHERE fm.user_id = ${uid} AND o.is_blocked = false
        AND o.plan = 'family' AND o.paid_until > now()
      LIMIT 1`;
    if (fam.length > 0) p = 'family';
  }
  return p;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Req = IncomingMessage & { method?: string; body?: unknown };

/** Маскируем email участника: dmitry@example.com → d***@example.com */
function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/** Настройки уведомлений из jsonb (битое/чужое — дефолт: всё включено).
 *  Строку тоже принимаем: некоторые драйверы возвращают jsonb как текст. */
function parseNotif(raw: unknown): { pantry: boolean; shopping: boolean; pro: boolean } {
  const def = { pantry: true, shopping: true, pro: true };
  let o: unknown = raw;
  if (typeof o === 'string') {
    try {
      o = JSON.parse(o);
    } catch {
      return def;
    }
  }
  if (!o || typeof o !== 'object') return def;
  const obj = o as Record<string, unknown>;
  return {
    pantry: typeof obj.pantry === 'boolean' ? obj.pantry : true,
    shopping: typeof obj.shopping === 'boolean' ? obj.shopping : true,
    pro: typeof obj.pro === 'boolean' ? obj.pro : true,
  };
}

const ACCOUNT_ACTIONS = new Set([
  'password-change',
  'delete',
  'notif',
  'family-invite',
  'family-join',
  'family-leave',
  'family-remove',
]);

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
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

  const secret = process.env.SESSION_SECRET?.trim() ?? '';
  const sql = db();
  if (!sql) return sendJson(503, { error: 'db_not_configured' });
  if (!secret || secret.length < 32) return sendJson(503, { error: 'session_secret_not_set' });

  try {
    await ensureSchema(sql);

    // ---------- GET: кабинет целиком ----------
    if (req.method === 'GET') {
      const token = bearerFromHeader(req.headers.authorization);
      if (!token) return sendJson(401, { error: 'no_token' });
      const uid = verifyToken(token, secret);
      if (!uid) return sendJson(401, { error: 'bad_token' });

      const week = mskWeekStart();
      const rows = await sql`
        SELECT u.id, u.email, u.plan, u.provider, u.notif_settings, u.quota_override,
               u.is_blocked, u.trial_ends_at, u.paid_until, u.created_at, s.count AS used
        FROM users u
        LEFT JOIN scan_usage s ON s.user_id = u.id AND s.week_start = ${week}
        WHERE u.id = ${uid}
        LIMIT 1`;
      const u = rows[0] as
        | (Pick<AccountUserRow, 'id' | 'email' | 'plan' | 'provider' | 'quota_override' | 'is_blocked' | 'trial_ends_at' | 'paid_until' | 'created_at' | 'notif_settings'> & { used: number | null })
        | undefined;
      if (!u) return sendJson(401, { error: 'user_not_found' });
      if (u.is_blocked) return sendJson(403, { error: 'blocked' });

      const basePlan = await effBasePlan(sql, u.id, u.plan, u.paid_until);

      // Семья: владелец (план family → семья создаётся автоматически) или участник
      let role: 'owner' | 'member' | null = null;
      let familyId: string | null = null;
      let invite: { code: string; expiresAt: string } | null = null;
      let members: Array<{ email: string; joinedAt: string }> = [];
      if (basePlan === 'family') {
        const own = await sql`
          INSERT INTO family (owner_id) VALUES (${uid})
          ON CONFLICT (owner_id) DO NOTHING
          RETURNING id`;
        if (own.length > 0) {
          role = 'owner';
          familyId = (own[0] as { id: string }).id;
        } else {
          const f = await sql`SELECT id FROM family WHERE owner_id = ${uid} LIMIT 1`;
          if (f.length > 0) {
            role = 'owner';
            familyId = (f[0] as { id: string }).id;
          }
        }
      } else {
        const fm = await sql`
          SELECT f.id FROM family_members fm JOIN family f ON f.id = fm.family_id
          WHERE fm.user_id = ${uid} LIMIT 1`;
        if (fm.length > 0) {
          role = 'member';
          familyId = (fm[0] as { id: string }).id;
        }
      }

      if (familyId) {
        const mRows = await sql`
          SELECT u.id, u.email, fm.joined_at FROM family_members fm
          JOIN users u ON u.id = fm.user_id
          WHERE fm.family_id = ${familyId}
          ORDER BY fm.joined_at`;
        members = mRows.map((r) => {
          const row = r as { id: string; email: string; joined_at: string | Date };
          return {
            userId: row.id,
            email: maskEmail(row.email),
            joinedAt: new Date(row.joined_at).toISOString(),
          };
        });
        if (role === 'owner') {
          const inv = await sql`
            SELECT code, expires_at FROM family_invites
            WHERE family_id = ${familyId} AND used_by IS NULL AND expires_at > now()
            ORDER BY created_at DESC LIMIT 1`;
          if (inv.length > 0) {
            const row = inv[0] as { code: string; expires_at: string | Date };
            invite = { code: row.code, expiresAt: new Date(row.expires_at).toISOString() };
          }
        }
      }

      return sendJson(200, {
        user: {
          id: u.id,
          email: u.email,
          provider: u.provider === 'yandex' ? 'yandex' : 'email',
          createdAt: new Date(u.created_at).toISOString(),
        },
        quota: quotaInfo(basePlan, u.quota_override, u.used ?? 0, u.trial_ends_at, new Date(), u.paid_until),
        notif: parseNotif(u.notif_settings),
        family: { role, invite, members, max: FAMILY_MAX_MEMBERS },
      });
    }

    // ---------- POST: действия ----------
    if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' });

    const ipHash = hashIp(clientIp(req.headers), secret);
    if (rateLimited(`account:${ipHash}`, AUTH_BURST.max, AUTH_BURST.windowMs)) {
      return sendJson(429, {
        error: 'rate_limited',
        detail: 'слишком много попыток — подождите несколько минут',
      });
    }

    let body: Record<string, unknown>;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body ?? {}) as Record<string, unknown>);
    } catch {
      return sendJson(400, { error: 'bad_json' });
    }
    const action = typeof body.action === 'string' && ACCOUNT_ACTIONS.has(body.action) ? body.action : null;
    if (!action) return sendJson(400, { error: 'bad_action' });

    const token = bearerFromHeader(req.headers.authorization);
    if (!token) return sendJson(401, { error: 'no_token' });
    const uid = verifyToken(token, secret);
    if (!uid) return sendJson(401, { error: 'bad_token' });

    const uRows = await sql`
      SELECT id, email, plan, provider, password_hash, password_salt, quota_override,
             is_blocked, trial_ends_at, paid_until, notif_settings, failed_count, failed_until
      FROM users WHERE id = ${uid} LIMIT 1`;
    const u = uRows[0] as AccountUserRow | undefined;
    if (!u) return sendJson(401, { error: 'user_not_found' });
    if (u.is_blocked) return sendJson(403, { error: 'blocked' });

    /** Проверка пароля с тем же счётчиком брутфорса, что и у входа */
    const checkPassword = async (password: unknown): Promise<boolean> => {
      const failedUntil = u.failed_until ? new Date(u.failed_until).getTime() : 0;
      if (failedUntil > Date.now()) return false;
      const ok = typeof password === 'string' && verifyPassword(password, u.password_salt, u.password_hash);
      if (ok) {
        if (Number(u.failed_count ?? 0) > 0 || u.failed_until) {
          await sql`UPDATE users SET failed_count = 0, failed_until = NULL WHERE id = ${u.id}`.catch(
            (e: unknown) => console.error('[account] failed reset error:', errMsg(e)),
          );
        }
        return true;
      }
      const nextFailed = Number(u.failed_count ?? 0) + 1;
      try {
        if (nextFailed >= LOGIN_MAX_FAILED) {
          await sql`UPDATE users SET failed_count = 0, failed_until = now() + (${LOGIN_LOCK_MINUTES} * interval '1 minute') WHERE id = ${u.id}`;
        } else {
          await sql`UPDATE users SET failed_count = ${nextFailed} WHERE id = ${u.id}`;
        }
      } catch (e) {
        console.error('[account] failed_count update error:', errMsg(e));
      }
      return false;
    };

    const isEmailProvider = u.provider !== 'yandex';

    switch (action) {
      // ---------- Смена пароля (только email-аккаунт) ----------
      case 'password-change': {
        if (!isEmailProvider) return sendJson(400, { error: 'yandex_no_password' });
        const newPass = validatePassword(body.newPassword);
        if (!newPass) {
          return sendJson(400, {
            error: 'bad_request',
            detail: 'новый пароль: от 8 символов, минимум буква и цифра',
          });
        }
        const ok = await checkPassword(body.currentPassword);
        if (!ok) {
          const failedUntil = u.failed_until ? new Date(u.failed_until).getTime() : 0;
          if (failedUntil > Date.now()) {
            const min = Math.max(1, Math.ceil((failedUntil - Date.now()) / 60_000));
            return sendJson(429, {
              error: 'account_locked',
              detail: `слишком много неверных паролей — попробуйте через ${min} мин`,
            });
          }
          return sendJson(401, { error: 'wrong_password' });
        }
        const { salt, hash } = hashPassword(newPass);
        await sql`UPDATE users SET password_hash = ${hash}, password_salt = ${salt} WHERE id = ${u.id}`;
        return sendJson(200, { ok: true });
      }

      // ---------- Удаление аккаунта (право по 152-ФЗ) ----------
      case 'delete': {
        if (isEmailProvider) {
          const ok = await checkPassword(body.password);
          if (!ok) {
            const failedUntil = u.failed_until ? new Date(u.failed_until).getTime() : 0;
            if (failedUntil > Date.now()) {
              const min = Math.max(1, Math.ceil((failedUntil - Date.now()) / 60_000));
              return sendJson(429, {
                error: 'account_locked',
                detail: `слишком много неверных паролей — попробуйте через ${min} мин`,
              });
            }
            return sendJson(401, { error: 'wrong_password' });
          }
        } else if (body.confirm !== true) {
          return sendJson(400, { error: 'confirm_required' });
        }
        await sql`DELETE FROM users WHERE id = ${u.id}`; // CASCADE: квоты, семья, handshakes
        return sendJson(200, { ok: true, deleted: true });
      }

      // ---------- Настройки уведомлений ----------
      case 'notif': {
        const saved = parseNotif(body.settings);
        // sql.json — канонический способ писать в jsonb через postgres.js:
        // строка с ::jsonb-кастом здесь молча не персистилась (регресс 2026-12-04).
        const upd = await sql`
          UPDATE users SET notif_settings = ${sql.json({
            pantry: saved.pantry,
            shopping: saved.shopping,
            pro: saved.pro,
          })}
          WHERE id = ${u.id}
          RETURNING notif_settings`;
        const stored = parseNotif((upd[0] as { notif_settings: unknown } | undefined)?.notif_settings);
        console.log(
          `[account] notif uid=${u.id} pantry=${stored.pantry} shopping=${stored.shopping} pro=${stored.pro}`,
        );
        return sendJson(200, { ok: true, notif: saved, stored });
      }

      // ---------- Семья: приглашение (владелец PRO Семья) ----------
      case 'family-invite': {
        if (
          normalizePlan(u.plan) !== 'family' ||
          !paidPlanActive('family', u.paid_until)
        ) {
          return sendJson(403, {
            error: 'family_required',
            detail: 'подписка PRO Семья не активна — оформите или продлите её в разделе PRO',
          });
        }
        const own = await sql`
          INSERT INTO family (owner_id) VALUES (${u.id})
          ON CONFLICT (owner_id) DO NOTHING
          RETURNING id`;
        const familyId = own.length > 0
          ? (own[0] as { id: string }).id
          : ((await sql`SELECT id FROM family WHERE owner_id = ${u.id} LIMIT 1`)[0] as { id: string } | undefined)?.id;
        if (!familyId) return sendJson(500, { error: 'family_create_failed' });
        const cnt = await sql`SELECT count(*) AS n FROM family_members WHERE family_id = ${familyId}`;
        const n = Number((cnt[0] as { n: string | number } | undefined)?.n ?? 0);
        if (n >= FAMILY_MAX_MEMBERS) return sendJson(409, { error: 'family_full' });
        // Одно активное приглашение: старые неиспользованные гасим
        await sql`DELETE FROM family_invites WHERE family_id = ${familyId} AND used_by IS NULL`;
        const code = randomBytes(16).toString('base64url');
        const ins = await sql`
          INSERT INTO family_invites (code, family_id, expires_at)
          VALUES (${code}, ${familyId}, now() + (${INVITE_TTL_DAYS} * interval '1 day'))
          RETURNING expires_at`;
        return sendJson(200, {
          ok: true,
          code,
          expiresAt: new Date((ins[0] as { expires_at: string | Date }).expires_at).toISOString(),
        });
      }

      // ---------- Семья: вступить по коду ----------
      case 'family-join': {
        const code = typeof body.code === 'string' ? body.code.trim().slice(0, 64) : '';
        if (!code) return sendJson(400, { error: 'invite_invalid' });
        const invRows = await sql`
          SELECT fi.family_id, fi.expires_at, fi.used_by, f.owner_id,
                 op.plan AS owner_plan, op.paid_until AS owner_paid_until
          FROM family_invites fi
          JOIN family f ON f.id = fi.family_id
          JOIN users op ON op.id = f.owner_id
          WHERE fi.code = ${code} LIMIT 1`;
        const inv = invRows[0] as
          | { family_id: string; expires_at: string | Date; used_by: string | null; owner_id: string; owner_plan: string; owner_paid_until: string | Date | null }
          | undefined;
        if (!inv || new Date(inv.expires_at).getTime() <= Date.now()) {
          return sendJson(400, { error: 'invite_invalid', detail: 'код недействителен или устарел' });
        }
        if (inv.used_by) return sendJson(400, { error: 'invite_used', detail: 'код уже использован' });
        if (
          normalizePlan(inv.owner_plan) !== 'family' ||
          !paidPlanActive('family', inv.owner_paid_until)
        ) {
          return sendJson(409, {
            error: 'family_required',
            detail: 'подписка владельца семьи больше не активна',
          });
        }
        if (inv.owner_id === u.id) return sendJson(400, { error: 'in_family_owner' });
        const already = await sql`SELECT 1 FROM family_members WHERE user_id = ${u.id} LIMIT 1`;
        if (already.length > 0) return sendJson(409, { error: 'in_family', detail: 'вы уже состоите в семье' });
        const cnt = await sql`SELECT count(*) AS n FROM family_members WHERE family_id = ${inv.family_id}`;
        if (Number((cnt[0] as { n: string | number } | undefined)?.n ?? 0) >= FAMILY_MAX_MEMBERS) {
          return sendJson(409, { error: 'family_full', detail: 'в семье уже максимум участников' });
        }
        await sql`
          INSERT INTO family_members (family_id, user_id) VALUES (${inv.family_id}, ${u.id})
          ON CONFLICT DO NOTHING`;
        await sql`UPDATE family_invites SET used_by = ${u.id} WHERE code = ${code}`;
        return sendJson(200, { ok: true });
      }

      // ---------- Семья: выйти (участник) ----------
      case 'family-leave': {
        const del = await sql`DELETE FROM family_members WHERE user_id = ${u.id} RETURNING user_id`;
        if (del.length === 0) return sendJson(404, { error: 'not_in_family' });
        return sendJson(200, { ok: true });
      }

      // ---------- Семья: удалить участника (владелец) ----------
      case 'family-remove': {
        const targetId = typeof body.userId === 'string' && body.userId.length >= 8 ? body.userId : '';
        if (!targetId) return sendJson(400, { error: 'bad_request' });
        const own = await sql`SELECT id FROM family WHERE owner_id = ${u.id} LIMIT 1`;
        const familyId = (own[0] as { id: string } | undefined)?.id;
        if (!familyId) return sendJson(403, { error: 'family_required' });
        const del = await sql`
          DELETE FROM family_members WHERE family_id = ${familyId} AND user_id = ${targetId}
          RETURNING user_id`;
        if (del.length === 0) return sendJson(404, { error: 'not_in_family' });
        return sendJson(200, { ok: true });
      }

      default:
        return sendJson(400, { error: 'bad_action' });
    }
  } catch (err) {
    return sendJson(500, { error: 'account_failed', detail: errMsg(err).slice(0, 200) });
  } finally {
    sql.end();
  }
}
