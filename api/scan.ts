/**
 * Vercel serverless function: POST /api/scan
 * Контракт: { image: dataURL } → { ingredients: string[], products: {name, confidence}[] }
 *
 * ⚠️ Файл самодостаточный: никаких относительных импортов (../server/…).
 * Vercel собирает api/*.ts как ESM, а Node-ESM не разрешает импорты без
 * расширения — из-за этого функция падает с FUNCTION_INVOCATION_FAILED.
 * Логика продублирована из server/scan-core.ts — при изменении синхронизируй.
 *
 * На Vercel провайдер выбирается по env (первый заданный побеждает):
 * 1) AI_BASE_URL + AI_API_KEY (+ AI_MODEL) — любой OpenAI-совместимый сервис;
 * 2) OPENROUTER_API_KEY — OpenRouter (открыт из РФ, есть бесплатные vision-модели);
 * 3) GEMINI_API_KEY — Gemini (резерв).
 * Путь z-ai-web-dev-sdk остался только в dev-плагине scan-api.ts.
 *
 * CORS: ответы всегда с Access-Control-Allow-Origin: *, OPTIONS отвечает 204 —
 * поэтому статические зеркала (GitHub Pages) могут вызывать этот API напрямую,
 * передав адрес деплоя в VITE_SCAN_API_URL при сборке зеркала.
 *
 * Этап 1 (квоты): если запрос несёт Bearer-токен аккаунта — сервер проверяет
 * недельный лимит сканов по ЭФФЕКТИВНОМУ тарифу (пробный ПРО при регистрации
 * даёт лимиты PRO на 7 дней; Лайт 1 / PRO 5 / Семья 25 на аккаунт, окно
 * Пн 00:00 МСК) и при исчерпании отвечает 429 {error:'quota', …}.
 * Этап 1.2 (защита): ГОСТЯМ — демо-квота ANON_SCANS_PER_WEEK сканов в неделю
 * по хешу IP (anon_usage); исчерпана → 429 {error:'anon_quota'}; БД недоступна
 * → 503 (fail-closed — дыра «безлимит для анонимов» закрыта); всплеск с одного
 * IP → 429 {error:'rate_limited'}. У владельца аккаунта сбой БД по-прежнему
 * не ломает скан (мягкая деградация).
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

export const config = {
  api: {
    // Фото после сжатия на клиенте весит ~100–300 КБ, но даём запас
    bodyParser: { sizeLimit: '5mb' },
  },
};

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const SCAN_PROMPT =
  'Ты — модуль распознавания продуктов в приложении для готовки. ' +
  'Посмотри на фото и перечисли ВСЕ съедобные продукты, которые видишь ' +
  '(содержимое холодильника, продукты на столе, готовое блюдо разложи на компоненты). ' +
  'Правила: от 3 до 12 наименований; по-русски; именительный падеж; ' +
  'множественное число, где уместно (помидоры, яйца, огурцы); ' +
  'без упаковок, посуды, приборов и непродуктов; без пояснений и комментариев. ' +
  'Для каждого продукта оцени уверенность: "high" — уверен, что определил верно; ' +
  '"medium" — продукт только похож на указанный, возможна ошибка. ' +
  'Ответ — СТРОГО валидный JSON без markdown-обёрток: ' +
  '{"ingredients": [{"name": "сыр", "confidence": "high"}, {"name": "сметана", "confidence": "medium"}]}';

/** Промпт распознавания кассового чека */
const RECEIPT_PROMPT =
  'Ты — модуль распознавания кассовых чеков в приложении для готовки. ' +
  'Прочитай фото кассового чека из продуктового магазина и перечисли купленные продукты питания. ' +
  'Расшифруй сокращения и убери бренды, вес, объём, жирность и цены ' +
  '(например, «Мол. Простоквашино 2,5% 930мл» → «молоко», «Филе кур. грудки охл.» → «куриное филе»). ' +
  'Правила: до 20 наименований; по-русски; именительный падеж; ' +
  'множественное число, где уместно (помидоры, яйца, огурцы); ' +
  'пропускай пакеты, бытовую химию, косметику, корм для животных и другие непродукты; ' +
  'не придумывай товары, которых нет в чеке; без пояснений и комментариев. ' +
  'Для каждого продукта оцени уверенность: "high" — строка чека прочитана уверенно; ' +
  '"medium" — строка неразборчива или неоднозначна. ' +
  'Если на фото нет чека или продуктов в нём нет, верни пустой список. ' +
  'Ответ — СТРОГО валидный JSON без markdown-обёрток: ' +
  '{"ingredients": [{"name": "молоко", "confidence": "high"}, {"name": "яйца", "confidence": "medium"}]}';

const RECEIPT_MAX_ITEMS = 20;

/** Распознанный продукт с уверенностью модели */
export interface DetectedProduct {
  name: string;
  confidence: 'high' | 'medium';
}

/**
 * Парсит ответ модели. Терпим к формату: принимает и новые объекты
 * {name, confidence}, и старые строки — так ответ старой модели не уронит API.
 */
export function extractProducts(raw: string, maxItems = 12): DetectedProduct[] {
  if (!raw) return [];
  // Убираем возможные markdown-обёртки ```json ... ```
  let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Фолбэк: вытаскиваем первый JSON-объект по регулярке
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return [];
    try {
      parsed = JSON.parse(match[0]);
    } catch {
      return [];
    }
  }
  const list = (parsed as { ingredients?: unknown })?.ingredients;
  if (!Array.isArray(list)) return [];

  const out: DetectedProduct[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    let name = '';
    let confidence: DetectedProduct['confidence'] = 'high';
    if (typeof item === 'string') {
      name = item;
    } else if (item && typeof item === 'object') {
      const o = item as { name?: unknown; confidence?: unknown };
      name = typeof o.name === 'string' ? o.name : '';
      confidence = o.confidence === 'medium' || o.confidence === 'low' ? 'medium' : 'high';
    }
    name = name.trim().replace(/^[«"'\-–—\s]+|[«"'\s]+$/g, '');
    if (name.length < 2 || name.length > 40) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, confidence });
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Уже настроенный бесплатный запасной vision-модель OpenRouter. */
const OPENROUTER_GEMMA_FALLBACK = 'google/gemma-4-26b-a4b-it:free';
/** Последний бесплатный запас: Particle, после NVIDIA и Gemma. */
const OPENROUTER_PARTICLE_FALLBACK = 'particle-ai/particle-1:free';
const OPENROUTER_NVIDIA_DEFAULT = 'nvidia/nemotron-3.5-super-vl:free';
const OPENROUTER_VISION_FALLBACKS = [OPENROUTER_GEMMA_FALLBACK, OPENROUTER_PARTICLE_FALLBACK];
/** Текст для экрана скана: без сырого JSON провайдера. */
const SCAN_OUTAGE_DETAIL =
  'Распознавание временно недоступно. Можно попробовать это фото ещё раз.';

/** Дескриптор выбранного vision-провайдера */
interface VisionProvider {
  kind: 'openai' | 'gemini';
  base?: string;
  key?: string;
  model?: string;
  /** Следующие модели: каждый запрос называет свою модель в поле model. */
  fallbackModels?: string[];
  /** Слот VISION_* / AI_*: при сбое можно уйти на OpenRouter Gemma. */
  customSlot?: boolean;
}

function uniqueModels(models: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of models) {
    const model = raw.trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    out.push(model);
  }
  return out;
}

function isOpenRouterBase(base: string | undefined): boolean {
  return (base ?? '').includes('openrouter.ai');
}

/**
 * Выбор провайдера по env (первый заданный побеждает):
 * 1) универсальный OpenAI-совместимый: VISION_BASE_URL + VISION_API_KEY, модель в VISION_MODEL
 *    (алиасы AI_BASE_URL/AI_API_KEY/AI_MODEL тоже принимаются — старое имя слота)
 * 2) OpenRouter: OPENROUTER_API_KEY (бесплатные vision-модели с суффиксом :free)
 * 3) Gemini: GEMINI_API_KEY (резерв)
 * Урок 2026-10-31: README учил ставить VISION_*, а код читал только AI_* —
 * из-за этого провайдер «не настраивался» и фото-скан всегда падал в демо.
 * Теперь слот один, имена взаимозаменяемы (VISION_* приоритетнее).
 */
function visionProvider(): VisionProvider | null {
  const aiBase = process.env.VISION_BASE_URL?.trim() || process.env.AI_BASE_URL?.trim();
  const aiKey = process.env.VISION_API_KEY?.trim() || process.env.AI_API_KEY?.trim();
  if (aiBase && aiKey) {
    const base = aiBase.replace(/\/+$/, '');
    const model = process.env.VISION_MODEL?.trim() || process.env.AI_MODEL?.trim() || '';
    return {
      kind: 'openai',
      base,
      key: aiKey,
      model,
      customSlot: true,
      // Если слот смотрит в OpenRouter, NVIDIA 503 должен уйти на Gemma, затем Particle.
      fallbackModels: isOpenRouterBase(base) ? OPENROUTER_VISION_FALLBACKS : undefined,
    };
  }
  const orKey = process.env.OPENROUTER_API_KEY?.trim();
  if (orKey) {
    // Дефолт — nvidia/nemotron-3.5-super-vl:free: единственная быстрая
    // не-reasoning бесплатная vision-модель без гео-блока Google AI Studio
    // («User location is not supported» — 2026-11-05). gemma-*:free и Particle
    // оставлены фолбэками: из РФ Google Gemma режет, Particle — последний запас.
    return {
      kind: 'openai',
      base: 'https://openrouter.ai/api/v1',
      key: orKey,
      model: process.env.OPENROUTER_MODEL?.trim() || OPENROUTER_NVIDIA_DEFAULT,
      fallbackModels: OPENROUTER_VISION_FALLBACKS,
    };
  }
  if (process.env.GEMINI_API_KEY?.trim()) return { kind: 'gemini' };
  return null;
}

/**
 * Любой OpenAI-совместимый API: POST {base}/chat/completions с контентом
 * [{type:'text'},{type:'image_url'}]. dataURL передаётся как есть.
 */
async function scanWithOpenAICompat(
  provider: VisionProvider,
  imageDataUrl: string,
  receipt = false,
  timeoutMs = 50_000,
): Promise<DetectedProduct[]> {
  const maxItems = receipt ? RECEIPT_MAX_ITEMS : 12;
  if (!provider.model) {
    throw new Error(
      'VISION_MODEL (или AI_MODEL) не задан — укажи модель провайдера (например, glm-4.5v для z.ai, llama-3.2-11b-vision-instruct для Groq, Qwen/Qwen2.5-VL-7B-Instruct для HuggingFace)',
    );
  }
  const models = uniqueModels([provider.model, ...(provider.fallbackModels ?? [])]);
  // Капа на рассуждение — только OpenRouter (унифицированный параметр;
  // прочие OpenAI-совместимые серверы могут споткнуться о незнакомое поле).
  // Урок 2026-11-05: nemotron пишет рассуждение в те же max_tokens, на сложном
  // фото (полный холодильник) переполняла даже 2000 — контент обрезался в
  // пустоту, API отвечал «продукты не найдены». Капа гарантирует место контенту.
  const isOpenRouter = isOpenRouterBase(provider.base);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, timeoutMs));
  try {
    let httpFailed: Error | null = null;
    let sawEmptyOk = false; // модель ответила 200, но продуктов не вернула
    for (const model of models) {
      let res: Response;
      try {
        res = await fetch(`${provider.base}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${provider.key ?? ''}`,
            'Content-Type': 'application/json',
          },
          signal: controller.signal,
          body: JSON.stringify({
            // Каждый шаг называет свою модель. Поле models не шлём: OpenRouter
            // иногда остаётся на первой модели, и следующий запрос снова
            // начинался бы с NVIDIA вместо Gemma или Particle.
            model,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: receipt ? RECEIPT_PROMPT : SCAN_PROMPT },
                  { type: 'image_url', image_url: { url: imageDataUrl } },
                ],
              },
            ],
            ...(isOpenRouter ? { reasoning: { max_tokens: 1000 } } : {}),
            // 3000: запас под рассуждение (капнутое) + JSON до 12 продуктов
            max_tokens: 3000,
            temperature: 0.2,
          }),
        });
      } catch (err) {
        if (controller.signal.aborted) throw err;
        httpFailed = err instanceof Error ? err : new Error(String(err));
        continue;
      }
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 200);
        httpFailed = new Error(`openai-compat ${res.status}: ${detail}`);
        continue; // 429/503/перегрузка — следующий запрос идёт уже со следующей моделью
      }
      const data: unknown = await res.json();
      const msg =
        (data as { choices?: Array<{ message?: { content?: string; reasoning?: unknown } }> })
          ?.choices?.[0]?.message ?? {};
      let products = extractProducts(msg.content ?? '', maxItems);
      if (products.length === 0 && typeof msg.reasoning === 'string' && msg.reasoning) {
        // Страховка: JSON мог остаться в блоке рассуждения (обрезанный контент)
        products = extractProducts(msg.reasoning, maxItems);
      }
      if (products.length > 0) return products;
      sawEmptyOk = true;
    }
    if (httpFailed && !sawEmptyOk) throw httpFailed;
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Скан выбранным провайдером. Если живой путь — слот VISION_* / AI_* без
 * запасной модели, после его сбоя пробуем Gemma, затем Particle на ключе
 * OpenRouter. Новых платных моделей нет, Yandex Vision не подключается.
 */
async function scanWithConfiguredProvider(
  provider: VisionProvider,
  imageDataUrl: string,
  receipt = false,
): Promise<DetectedProduct[]> {
  const started = Date.now();
  try {
    if (provider.kind === 'gemini') return await scanWithGemini(imageDataUrl, receipt);
    return await scanWithOpenAICompat(provider, imageDataUrl, receipt);
  } catch (err) {
    const orKey = process.env.OPENROUTER_API_KEY?.trim();
    const alreadyOpenRouter = isOpenRouterBase(provider.base);
    if (provider.customSlot && orKey && !alreadyOpenRouter) {
      const left = 50_000 - (Date.now() - started);
      if (left < 2_000) throw err;
      console.error('[scan] custom vision slot failed, trying OpenRouter Gemma then Particle');
      return await scanWithOpenAICompat(
        {
          kind: 'openai',
          base: 'https://openrouter.ai/api/v1',
          key: orKey,
          model: OPENROUTER_GEMMA_FALLBACK,
          fallbackModels: [OPENROUTER_PARTICLE_FALLBACK],
        },
        imageDataUrl,
        receipt,
        left,
      );
    }
    throw err;
  }
}

/** Для ответа клиенту: не отдаём сырой JSON провайдера. */
function publicScanFailureDetail(err: unknown): string {
  const msg = errMsg(err);
  if (/перегружен|rate.?limit|\b429\b/i.test(msg)) {
    return 'сервис распознавания перегружен — попробуйте ещё раз через минуту';
  }
  return SCAN_OUTAGE_DETAIL;
}

/** Google AI Studio (Gemini Flash) — бесплатный тариф, резервный путь */
async function scanWithGemini(imageDataUrl: string, receipt = false): Promise<DetectedProduct[]> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    throw new Error(
      'Ни AI_API_KEY, ни OPENROUTER_API_KEY, ни GEMINI_API_KEY не заданы — добавь ключ в Vercel: Settings → Environment Variables',
    );
  }

  // gemini-2.0-flash выключен 01.06.2026, а gemini-2.5-flash-lite Google закрыл
  // для новых пользователей (404 «no longer available to new users») — дефолт
  // 3.5-flash-lite. Свежее/другое задаётся через GEMINI_MODEL, квоты плавают —
  // сверяйся с AI Studio → Rate limits.
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const match = imageDataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (!match) throw new Error('bad image data url');
  const [, mime, base64] = match;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50_000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: receipt ? RECEIPT_PROMPT : SCAN_PROMPT }, { inline_data: { mime_type: mime, data: base64 } }],
            },
          ],
          // запас на thinking-токены: на 512 у reasoning-моделей контент не влезает
          generationConfig: { temperature: 0.2, maxOutputTokens: 2000 },
        }),
      },
    );
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200);
      throw new Error(`gemini ${res.status}: ${detail}`);
    }
    const data: unknown = await res.json();
    const parts = (
      data as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      }
    )?.candidates?.[0]?.content?.parts;
    const text = (parts ?? []).map((p) => p.text ?? '').join('');
    return extractProducts(text, receipt ? RECEIPT_MAX_ITEMS : 12);
  } finally {
    clearTimeout(timer);
  }
}

type Req = IncomingMessage & { method?: string; body?: unknown };

/** CORS для статических зеркал (GitHub Pages): клиент зовёт этот API напрямую */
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
 * account.ts (api-функции самодостаточные).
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

/** Публичный /api/scan-receipt приходит сюда через rewrite ?route=receipt. */
function isReceiptRoute(req: IncomingMessage): boolean {
  const url = new URL(req.url ?? '/', 'https://localhost');
  if (url.pathname.endsWith('/api/scan-receipt')) return true;
  if (url.searchParams.get('route') === 'receipt') return true;
  const orig = req.headers['x-vercel-rewrite'];
  const origStr = Array.isArray(orig) ? orig[0] : orig;
  return typeof origStr === 'string' && origStr.includes('/api/scan-receipt');
}

/**
 * Скан чека: только для аккаунтов, отдельный недельный счётчик
 * (Лайт 1 / PRO 5 / Семья 25). Fail-closed: без БД чек не распознаём.
 */
async function handleReceipt(
  req: Req,
  image: string,
  secret: string,
  sendJson: (status: number, data: unknown) => void,
): Promise<void> {
  const bearer = bearerFromHeader(req.headers.authorization);
  if (!bearer) {
    sendJson(401, { error: 'no_token' });
    return;
  }
  const uid = secret.length >= 32 ? verifyToken(bearer, secret) : null;
  if (!uid) {
    sendJson(401, { error: 'bad_token' });
    return;
  }
  const provider = visionProvider();
  if (!provider) {
    sendJson(501, { error: 'no_provider' });
    return;
  }
  const dbUrl = process.env.DATABASE_URL?.trim();
  const unavailable = () =>
    sendJson(503, {
      error: 'db_unavailable',
      detail: 'сервис распознавания временно недоступен — попробуйте позже',
    });
  if (!dbUrl || !/^(postgres|postgresql):\/\//.test(dbUrl)) {
    unavailable();
    return;
  }
  const sql = postgres(dbUrl, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
  try {
    const week = mskWeekStart();
    let info: QuotaInfo;
    try {
      await ensureSchema(sql);
      await sql`
        CREATE TABLE IF NOT EXISTS receipt_usage (
          user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          week_start date NOT NULL,
          count      integer NOT NULL DEFAULT 0,
          updated_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (user_id, week_start)
        )`;
      const rows = await sql`
        SELECT u.id, u.plan, u.quota_override, u.is_blocked, u.trial_ends_at, u.paid_until, r.count AS used
        FROM users u
        LEFT JOIN receipt_usage r ON r.user_id = u.id AND r.week_start = ${week}
        WHERE u.id = ${uid}
        LIMIT 1`;
      const u = rows[0] as
        | {
            id: string;
            plan: string;
            quota_override: number | null;
            is_blocked: boolean;
            trial_ends_at: string | Date | null;
            paid_until: string | Date | null;
            used: number | null;
          }
        | undefined;
      if (!u) {
        sendJson(401, { error: 'user_not_found' });
        return;
      }
      if (u.is_blocked) {
        sendJson(403, { error: 'blocked' });
        return;
      }
      const basePlan = await effBasePlan(sql, u.id, u.plan, u.paid_until);
      info = quotaInfo(basePlan, u.quota_override, u.used ?? 0, u.trial_ends_at, new Date(), u.paid_until);
    } catch (err) {
      console.error('[scan-receipt] quota db error:', errMsg(err));
      unavailable();
      return;
    }
    if (info.left <= 0) {
      sendJson(429, { error: 'quota', ...info });
      return;
    }
    try {
      const products = await scanWithConfiguredProvider(provider, image, true);
      if (products.length === 0) {
        sendJson(502, { error: 'no_ingredients' });
        return;
      }
      let used = info.used + 1;
      try {
        const up = await sql`
          INSERT INTO receipt_usage (user_id, week_start, count)
          VALUES (${uid}, ${week}, 1)
          ON CONFLICT (user_id, week_start)
          DO UPDATE SET count = receipt_usage.count + 1, updated_at = now()
          RETURNING count`;
        used = Number((up[0] as { count: number }).count);
      } catch (qerr) {
        console.error('[scan-receipt] quota increment failed:', errMsg(qerr));
      }
      sendJson(200, {
        mode: 'receipt',
        ingredients: products.map((p) => p.name),
        products,
        receipt: { left: Math.max(0, info.limit - used), limit: info.limit, resetsAt: info.resetsAt },
      });
    } catch (err) {
      console.error('[scan-receipt] scan_failed:', errMsg(err));
      sendJson(502, { error: 'scan_failed', detail: publicScanFailureDetail(err) });
    }
  } finally {
    sql.end().catch(() => {});
  }
}

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
  const sendJson = (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    setCors(res, req.headers.origin);
    res.end(JSON.stringify(data));
  };

  // Preflight для кросс-доменных запросов с зеркал (должен отвечать 2xx)
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    setCors(res, req.headers.origin);
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(405, { error: 'method_not_allowed' });
    return;
  }

  let body: { image?: unknown };
  try {
    body =
      typeof req.body === 'string'
        ? JSON.parse(req.body)
        : ((req.body ?? {}) as { image?: unknown });
  } catch {
    sendJson(400, { error: 'bad_json' });
    return;
  }

  const image = body?.image;
  if (typeof image !== 'string' || !image.startsWith('data:image/')) {
    sendJson(400, { error: 'bad_image' });
    return;
  }

  // ---- Этап 1.2: защита сканера ----
  // 1) Всплеск с одного IP — грубая отсечка серийных запросов (защита ИИ-ключа).
  // 2) Владелец аккаунта (Bearer) — недельная квота тарифа (users/scan_usage).
  // 3) Гость — демо-квота ANON_SCANS_PER_WEEK по хешу IP (anon_usage), fail-closed.
  const secret = process.env.SESSION_SECRET?.trim() ?? '';
  const ipHash = hashIp(clientIp(req.headers), secret || 'scanrecipe-anon');

  if (rateLimited(`scan:${ipHash}`, SCAN_BURST.max, SCAN_BURST.windowMs)) {
    sendJson(429, {
      error: 'rate_limited',
      detail: 'слишком много сканов подряд — подождите несколько минут',
    });
    return;
  }

  if (isReceiptRoute(req)) {
    await handleReceipt(req, image, secret, sendJson);
    return;
  }

  const bearer = bearerFromHeader(req.headers.authorization);
  let quotaCtx: { sql: postgres.Sql; uid: string } | null = null;
  let anonCtx: { sql: postgres.Sql; ipHash: string } | null = null;
  if (bearer) {
    const uid = secret.length >= 32 ? verifyToken(bearer, secret) : null;
    if (!uid) {
      // Просроченный/чужой токен: НЕ проводим как анонима — клиент должен
      // перелогиниться (иначе квоту можно было бы сбросить, удалив токен)
      sendJson(401, { error: 'bad_token' });
      return;
    }
    const dbUrl = process.env.DATABASE_URL?.trim();
    if (dbUrl && /^(postgres|postgresql):\/\//.test(dbUrl)) {
      const sql = postgres(dbUrl, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
      try {
        await ensureSchema(sql);
        const week = mskWeekStart();
        const rows = await sql`
          SELECT u.id, u.email, u.plan, u.quota_override, u.is_blocked, u.trial_ends_at, u.paid_until, s.count AS used
          FROM users u
          LEFT JOIN scan_usage s ON s.user_id = u.id AND s.week_start = ${week}
          WHERE u.id = ${uid}
          LIMIT 1`;
        const u = rows[0] as
          | {
              id: string;
              email: string;
              plan: string;
              quota_override: number | null;
              is_blocked: boolean;
              trial_ends_at: string | Date | null;
              paid_until: string | Date | null;
              used: number | null;
            }
          | undefined;
        if (!u) {
          sendJson(401, { error: 'user_not_found' });
          return;
        }
        if (u.is_blocked) {
          sendJson(403, { error: 'blocked' });
          return;
        }
        // Квота — по ЭФФЕКТИВНОМУ тарифу: активная подписка (paid_until) и
        // семья участника дают платный тариф, пробный поднимает Лайт до PRO
        const basePlan = await effBasePlan(sql, u.id, u.plan, u.paid_until);
        const info = quotaInfo(basePlan, u.quota_override, u.used ?? 0, u.trial_ends_at, new Date(), u.paid_until);
        if (info.left <= 0) {
          sendJson(429, { error: 'quota', ...info });
          return;
        }
        quotaCtx = { sql, uid };
      } catch (err) {
        // БД недоступна: не валим сканер (мягкая деградация), квота просто не учтётся
        sql.end().catch(() => {});
        console.error('[scan] quota db error:', errMsg(err));
      }
    }
  } else {
    // Гость: честная демо-квота по хешу IP. Fail-closed: без БД счётчик не
    // проверить — 503 вместо прежнего безлимита (закрытая дыра этапа 1).
    const dbUrl = process.env.DATABASE_URL?.trim();
    if (!dbUrl || !/^(postgres|postgresql):\/\//.test(dbUrl)) {
      sendJson(503, {
        error: 'db_unavailable',
        detail: 'сервис распознавания временно недоступен — попробуйте позже',
      });
      return;
    }
    const sql = postgres(dbUrl, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
    try {
      await ensureSchema(sql);
      const week = mskWeekStart();
      const rows = await sql`
        SELECT count FROM anon_usage WHERE ip_hash = ${ipHash} AND week_start = ${week}
        LIMIT 1`;
      const used = Number((rows[0] as { count: number } | undefined)?.count ?? 0);
      if (used >= ANON_SCANS_PER_WEEK) {
        sql.end().catch(() => {});
        sendJson(429, {
          error: 'anon_quota',
          anonLeft: 0,
          anonLimit: ANON_SCANS_PER_WEEK,
          resetsAt: nextWeekResetIso(),
          detail: 'Бесплатные сканы гостя на эту неделю закончились — создайте аккаунт',
        });
        return;
      }
      anonCtx = { sql, ipHash };
    } catch (err) {
      sql.end().catch(() => {});
      console.error('[scan] anon quota db error:', errMsg(err));
      sendJson(503, {
        error: 'db_unavailable',
        detail: 'сервис распознавания временно недоступен — попробуйте позже',
      });
      return;
    }
  }

  try {
    // Без провайдера — 501: клиент понимает этот статус как «демо-режим»
    const provider = visionProvider();
    if (!provider) {
      sendJson(501, { error: 'no_provider' });
      return;
    }

    const products = await scanWithConfiguredProvider(provider, image);
    if (products.length === 0) {
      sendJson(502, { error: 'no_ingredients' });
      return;
    }

    // Скан успешен — списываем один скан квоты (после успеха, чтобы неудачные
    // попытки ИИ не съедали лимит): владельцу — scan_usage, гостю — anon_usage.
    let anonLeftAfter: number | null = null;
    if (quotaCtx) {
      try {
        await quotaCtx.sql`
          INSERT INTO scan_usage (user_id, week_start, count)
          VALUES (${quotaCtx.uid}, ${mskWeekStart()}, 1)
          ON CONFLICT (user_id, week_start)
          DO UPDATE SET count = scan_usage.count + 1, updated_at = now()`;
      } catch (qerr) {
        // учёт не должен ломать скан
        console.error('[scan] quota increment failed:', errMsg(qerr));
      }
    } else if (anonCtx) {
      try {
        const up = await anonCtx.sql`
          INSERT INTO anon_usage (ip_hash, week_start, count)
          VALUES (${anonCtx.ipHash}, ${mskWeekStart()}, 1)
          ON CONFLICT (ip_hash, week_start)
          DO UPDATE SET count = anon_usage.count + 1, updated_at = now()
          RETURNING count`;
        anonLeftAfter = Math.max(
          0,
          ANON_SCANS_PER_WEEK - Number((up[0] as { count: number }).count),
        );
      } catch (qerr) {
        console.error('[scan] anon quota increment failed:', errMsg(qerr));
      }
    }

    // ingredients — плоские имена (обратная совместимость), products — с уверенностью
    sendJson(200, {
      ingredients: products.map((p) => p.name),
      products,
      // Гостю — остаток демо-квоты (UI показывает «осталось N бесплатных»)
      ...(anonCtx
        ? {
            anon: {
              left: anonLeftAfter ?? 0,
              limit: ANON_SCANS_PER_WEEK,
              resetsAt: nextWeekResetIso(),
            },
          }
        : {}),
    });
  } catch (err) {
    console.error('[scan] scan_failed:', errMsg(err));
    sendJson(502, { error: 'scan_failed', detail: publicScanFailureDetail(err) });
  } finally {
    quotaCtx?.sql.end().catch(() => {});
    anonCtx?.sql.end().catch(() => {});
  }
}
