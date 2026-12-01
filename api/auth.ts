/**
 * Vercel serverless function: /api/auth (этап 1 — аккаунты email+пароль).
 *
 * GET  /api/auth   → Bearer-токен → { user, quota } (профиль + остаток сканов)
 * POST /api/auth   → { action: 'register' | 'login', email, password }
 *                    → { token, user, quota }
 *
 * ⚠️ Файл самодостаточный: никаких относительных импортов (../server/…) —
 * см. урок в DEPLOY.md (FUNCTION_INVOCATION_FAILED). Каноник логики живёт в
 * server/auth-core.ts и продублирован ниже между SYNC-маркерами; после правок
 * запускай `node scripts/check-api-sync.mjs`.
 *
 * Env Vercel:
 *   DATABASE_URL   — Postgres (Vercel Postgres/Neon). Без него функции auth
 *                    отвечают 503 db_not_configured, а сканер работает как раньше.
 *   SESSION_SECRET — секрет HMAC для токенов (>= 32 символов).
 *
 * Сессии — stateless Bearer-токены (Authorization: Bearer …): сайт и API живут
 * на разных доменах (scanrecipe.ru / api.scanrecipe.ru), cookie-сессии там
 * ненадёжны (SameSite/third-party), поэтому токен хранится в localStorage.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import postgres from 'postgres';

//<SYNC:auth-core>
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

type Plan = 'lite' | 'pro' | 'family';

/** Недельные лимиты сканов НА АККАУНТ (финальные тарифы, согласованы 2026-12-01) */
const PLAN_SCANS_PER_WEEK: Record<Plan, number> = {
  lite: 1, // Лайт 0₽
  pro: 5, // PRO 199₽/мес или 1490₽/год
  family: 25, // Семья 890₽/мес или 8900₽/год
};

const PLAN_LABELS_RU: Record<Plan, string> = {
  lite: 'Лайт',
  pro: 'PRO',
  family: 'Семья',
};

/** Приводим что угодно к валидному тарифу (дефолт — Лайт) */
function normalizePlan(v: unknown): Plan {
  return v === 'pro' || v === 'family' ? v : 'lite';
}

/** Эффективный лимит: персональный оверрайд админа побеждает тариф */
function effectiveQuota(plan: Plan, quotaOverride: number | null): number {
  if (typeof quotaOverride === 'number' && Number.isFinite(quotaOverride) && quotaOverride >= 0) {
    return Math.floor(quotaOverride);
  }
  return PLAN_SCANS_PER_WEEK[plan];
}

/**
 * Метка начала текущей недели: понедельник 00:00 Europe/Moscow (UTC+3, без DST).
 * Возвращаем 'YYYY-MM-DD' — так строка в scan_usage сама «пересоздаётся» каждую
 * неделю: новая неделя = новая строка, счётчик обнуляется без крон-джобов.
 */
function mskWeekStart(now: Date = new Date()): string {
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
function nextWeekResetIso(now: Date = new Date()): string {
  const msk = new Date(now.getTime() + 3 * 3600_000);
  const daysSinceMonday = (msk.getUTCDay() + 6) % 7;
  const nextMondayWall = Date.UTC(
    msk.getUTCFullYear(),
    msk.getUTCMonth(),
    msk.getUTCDate() - daysSinceMonday + 7,
  );
  return new Date(nextMondayWall - 3 * 3600_000).toISOString();
}

const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };

function hashPassword(password: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex ?? randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTS).toString('hex');
  return { salt, hash };
}

function verifyPassword(password: string, saltHex: string, hashHex: string): boolean {
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, saltHex, SCRYPT_KEYLEN, SCRYPT_OPTS);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

const TOKEN_TTL_DAYS = 30;

/**
 * Токен = base64url({uid, exp}) + '.' + HMAC-SHA256(payload, secret).
 * Без состояния: серверу не нужна таблица сессий, выход — просто удалить токен
 * на клиенте (отзыв не нужен для этапа 1; компрометация лечится сменой SESSION_SECRET).
 */
function signToken(uid: string, secret: string, now: Date = new Date()): string {
  const payload = Buffer.from(
    JSON.stringify({ uid, exp: Math.floor(now.getTime() / 1000) + TOKEN_TTL_DAYS * 86400 }),
    'utf8',
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** Возвращает uid или null (истёк, подделан, битый формат) */
function verifyToken(token: string, secret: string, now: Date = new Date()): string | null {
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
function bearerFromHeader(header: string | undefined | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Нормализованный email или null (приводим к нижнему регистру) */
function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 6 || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

/** Пароль: 8–100 символов, минимум одна буква и одна цифра */
function validatePassword(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length < 8 || raw.length > 100) return null;
  if (!/[a-zA-Zа-яА-ЯёЁ]/.test(raw) || !/[0-9]/.test(raw)) return null;
  return raw;
}

interface QuotaInfo {
  plan: Plan;
  planLabel: string;
  limit: number;
  used: number;
  left: number;
  resetsAt: string;
}

function quotaInfo(
  plan: Plan,
  quotaOverride: number | null,
  used: number,
  now: Date = new Date(),
): QuotaInfo {
  const limit = effectiveQuota(plan, quotaOverride);
  return {
    plan,
    planLabel: PLAN_LABELS_RU[plan],
    limit,
    used,
    left: Math.max(0, limit - used),
    resetsAt: nextWeekResetIso(now),
  };
}

/** SQL создания таблиц (идемпотентно; используется db/schema.sql и db-setup) */
const SCHEMA_SQL = `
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
  plan_updated_at timestamptz NOT NULL DEFAULT now()
);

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
`;
//</SYNC:auth-core>

/* ==================== Работа с БД ==================== */

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  password_salt: string;
  plan: string;
  quota_override: number | null;
  is_blocked: boolean;
}

/** Подключение на вызов (serverless: max 1, короткий idle) */
function db(): postgres.Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^(postgres|postgresql):\/\//.test(url)) return null;
  return postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 10 });
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Req = IncomingMessage & { method?: string; body?: unknown };

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
  const sendJson = (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.end(JSON.stringify(data));
  };

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.end();
    return;
  }

  const secret = process.env.SESSION_SECRET?.trim() ?? '';
  const sql = db();
  if (!sql) return sendJson(503, { error: 'db_not_configured' });
  if (!secret || secret.length < 32) return sendJson(503, { error: 'session_secret_not_set' });

  try {
    // ---------- GET: профиль по Bearer ----------
    if (req.method === 'GET') {
      const token = bearerFromHeader(req.headers.authorization);
      if (!token) return sendJson(401, { error: 'no_token' });
      const uid = verifyToken(token, secret);
      if (!uid) return sendJson(401, { error: 'bad_token' });

      const week = mskWeekStart();
      const rows = await sql`
        SELECT u.id, u.email, u.plan, u.quota_override, u.is_blocked, s.count AS used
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
            used: number | null;
          }
        | undefined;
      if (!u) return sendJson(401, { error: 'user_not_found' });
      if (u.is_blocked) return sendJson(403, { error: 'blocked' });

      const plan = normalizePlan(u.plan);
      return sendJson(200, {
        user: { id: u.id, email: u.email, plan },
        quota: quotaInfo(plan, u.quota_override, u.used ?? 0),
      });
    }

    // ---------- POST: register / login ----------
    if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' });

    let body: { action?: unknown; email?: unknown; password?: unknown };
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body ?? {}) as typeof body);
    } catch {
      return sendJson(400, { error: 'bad_json' });
    }

    const email = normalizeEmail(body.email);
    const password = validatePassword(body.password);
    if (!email || !password) {
      return sendJson(400, {
        error: 'bad_request',
        detail: 'email некорректен или пароль меньше 8 символов / без буквы или цифры',
      });
    }

    const action = body.action === 'register' ? 'register' : body.action === 'login' ? 'login' : null;
    if (!action) return sendJson(400, { error: 'bad_action' });

    if (action === 'register') {
      const exists = await sql`SELECT 1 FROM users WHERE email = ${email} LIMIT 1`;
      if (exists.length > 0) return sendJson(409, { error: 'email_taken' });
      const { salt, hash } = hashPassword(password);
      const inserted = await sql`
        INSERT INTO users (email, password_hash, password_salt)
        VALUES (${email}, ${hash}, ${salt})
        RETURNING id, email, plan`;
      const u = inserted[0] as { id: string; email: string; plan: string };
      const plan = normalizePlan(u.plan);
      return sendJson(200, {
        token: signToken(u.id, secret),
        user: { id: u.id, email: u.email, plan },
        quota: quotaInfo(plan, null, 0),
      });
    }

    // login
    const rows = await sql`
      SELECT id, email, plan, password_hash, password_salt, quota_override, is_blocked
      FROM users WHERE email = ${email} LIMIT 1`;
    const u = rows[0] as UserRow | undefined;
    if (!u || !verifyPassword(password, u.password_salt, u.password_hash)) {
      return sendJson(401, { error: 'bad_credentials' });
    }
    if (u.is_blocked) return sendJson(403, { error: 'blocked' });

    const usedRows = await sql`
      SELECT count FROM scan_usage WHERE user_id = ${u.id} AND week_start = ${mskWeekStart()} LIMIT 1`;
    const used = (usedRows[0] as { count: number } | undefined)?.count ?? 0;
    const plan = normalizePlan(u.plan);
    return sendJson(200, {
      token: signToken(u.id, secret),
      user: { id: u.id, email: u.email, plan },
      quota: quotaInfo(plan, u.quota_override, used),
    });
  } catch (err) {
    // unique violation на email (гонка двух регистраций) — честный 409
    const code = (err as { code?: string })?.code;
    if (code === '23505') return sendJson(409, { error: 'email_taken' });
    return sendJson(500, { error: 'auth_failed', detail: errMsg(err).slice(0, 200) });
  } finally {
    sql.end();
  }
}
