/**
 * Vercel serverless function: /api/pro-recipe (безопасность пайволла,
 * запрос владельца 2026-12-06).
 *
 * GET /api/pro-recipe?id=<dish-id> → Bearer → { ok, id, ingredients, steps }
 *
 * Тексты ингредиентов и шагов авторских (PRO) блюд НЕ лежат в статическом
 * JS на GitHub Pages — их держит lib/pro-recipes-data.ts (генерирует
 * scripts/strip-pro-recipes.mjs; файл вне api/ — лимит Vercel Hobby ≤ 12
 * функций). Сервер отдаёт рецепт только пользователю
 * с активным доступом: платный PRO/Семья (учитывая paid_until и членство в
 * семье владельца) или пробный период (trial_ends_at). Истёкшая подписка
 * или триал → 403 pro_required, фронт показывает витрину.
 *
 * Защита: строгий CORS (только домены СканРецепт), Bearer-токен тот же, что
 * у /api/auth, /api/scan и /api/diary; всплесковый лимитер по uid.
 *
 * ⚠️ Файл самодостаточный: каноники auth-core продублированы ниже (как в
 * api/diary.ts), единая точка текстов — lib/pro-recipes-data.ts (вне api/
 * из-за лимита Vercel Hobby; в бандл vite не импортируется).
 *
 * Env Vercel: DATABASE_URL, SESSION_SECRET.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import postgres from 'postgres';
import { createHmac, timingSafeEqual } from 'node:crypto';

import { PRO_RECIPES } from '../lib/pro-recipes-data';

/* ==================== Токены (каноник auth-core) ==================== */

/** Срок жизни Bearer-токена (как у /api/auth) */
const TOKEN_TTL_DAYS = 30;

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

/* ==================== Тарифы (каноник account-core) ==================== */

export type Plan = 'lite' | 'pro' | 'family';

/** Значение trial_ends_at из БД → Date или null (битая/чужая строка — null) */
function trialDate(trialEndsAt: Date | string | null | undefined): Date | null {
  if (!trialEndsAt) return null;
  const t = trialEndsAt instanceof Date ? trialEndsAt : new Date(trialEndsAt);
  return Number.isNaN(t.getTime()) ? null : t;
}

/** Активен ли пробный период в момент now */
function trialActive(
  trialEndsAt: Date | string | null | undefined,
  now = new Date(),
): boolean {
  const t = trialDate(trialEndsAt);
  return t !== null && t.getTime() > now.getTime();
}

/**
 * Активен ли ПЛАТНЫЙ тариф с учётом срока оплаты (users.paid_until):
 * Лайт всегда «активен»; PRO/Семья — пока paid_until в будущем.
 */
function paidPlanActive(
  plan: Plan,
  paidUntil: Date | string | null | undefined,
  now = new Date(),
): boolean {
  if (plan === 'lite') return true;
  if (!paidUntil) return false;
  const t = paidUntil instanceof Date ? paidUntil : new Date(paidUntil);
  return !Number.isNaN(t.getTime()) && t.getTime() > now.getTime();
}

/** Приводим строку БД к тарифу (битое значение → Лайт) */
function normalizePlan(v: string): Plan {
  return v === 'pro' || v === 'family' ? v : 'lite';
}

/* ==================== Всплесковый лимитер ==================== */

const rateBuckets = new Map<string, number[]>();

/** true — лимит превышен, запрос надо отклонить (скользящее окно) */
function rateLimited(key: string, max: number, windowMs: number, now = Date.now()): boolean {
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

/** PRO-рецепты: всплеск на аккаунт (просмотр рецептов частый, но не сотни в минуту) */
const PRO_RECIPE_BURST = { max: 40, windowMs: 5 * 60_000 } as const;

/* ==================== Хендлер ==================== */

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Req = IncomingMessage & { method?: string; body?: unknown };

/**
 * Строгий CORS (запрос владельца 2026-12-06): ACAO только для собственных
 * доменов СканРецепт; без Origin (curl/мониторинг) заголовок не ставится.
 */
const ALLOWED_ORIGINS = new Set([
  'https://scanrecipe.ru',
  'https://www.scanrecipe.ru',
  'https://scanrecipe.online', // зеркало (deploy-online.sh)
]);

function setCors(res: ServerResponse, origin: string | undefined): void {
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
}

/** Подключение на вызов (serverless: max 1, короткий idle) — как в api/diary.ts */
function db(): postgres.Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !/^(postgres|postgresql):\/\//.test(url)) return null;
  return postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20, prepare: false });
}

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

  if (req.method !== 'GET') {
    return sendJson(405, { error: 'method_not_allowed' });
  }

  const secret = process.env.SESSION_SECRET?.trim() ?? '';
  const sql = db();
  if (!sql) return sendJson(503, { error: 'db_not_configured' });
  if (!secret || secret.length < 32) return sendJson(503, { error: 'session_secret_not_set' });

  // id блюда — только из разрешённого словаря серверных данных
  const url = new URL(req.url ?? '/api/pro-recipe', 'https://api.scanrecipe.ru');
  const dishId = url.searchParams.get('id')?.trim() ?? '';
  if (!dishId) return sendJson(400, { error: 'no_id' });
  if (!(dishId in PRO_RECIPES)) return sendJson(404, { error: 'unknown_dish' });

  const token = bearerFromHeader(req.headers.authorization);
  if (!token) return sendJson(401, { error: 'no_token' });
  const uid = verifyToken(token, secret);
  if (!uid) return sendJson(401, { error: 'bad_token' });

  if (rateLimited(`prorec:${uid}`, PRO_RECIPE_BURST.max, PRO_RECIPE_BURST.windowMs)) {
    return sendJson(429, { error: 'rate_limited', detail: 'слишком часто — подождите несколько минут' });
  }

  try {
    const rows = await sql`
      SELECT plan, paid_until, trial_ends_at, is_blocked
      FROM users WHERE id = ${uid} LIMIT 1`;
    const u = rows[0] as {
      plan: string;
      paid_until: Date | string | null;
      trial_ends_at: Date | string | null;
      is_blocked: boolean | null;
    } | undefined;
    if (!u) return sendJson(401, { error: 'user_not_found' });
    if (u.is_blocked) return sendJson(403, { error: 'blocked' });

    // Эффективный доступ: платный PRO/Семья (учитывая paid_until), членство
    // в семье владельца с активной подпиской (как effBasePlan в api/scan.ts)
    // или активный пробный период. Сервер — единственный источник правды.
    let plan = normalizePlan(u.plan);
    if (!paidPlanActive(plan, u.paid_until)) plan = 'lite';
    if (plan === 'lite' && !trialActive(u.trial_ends_at)) {
      const fam = await sql`
        SELECT 1 FROM family_members fm
        JOIN family f ON f.id = fm.family_id
        JOIN users o ON o.id = f.owner_id
        WHERE fm.user_id = ${uid} AND o.is_blocked = false
          AND o.plan = 'family' AND o.paid_until > now()
        LIMIT 1`;
      if (fam.length > 0) plan = 'family';
    }
    if (plan === 'lite') {
      return sendJson(403, { error: 'pro_required' });
    }

    const recipe = PRO_RECIPES[dishId];
    return sendJson(200, {
      ok: true,
      id: dishId,
      ingredients: recipe.ingredients,
      steps: recipe.steps,
    });
  } catch (e) {
    console.error('[pro-recipe] failed:', errMsg(e));
    return sendJson(500, { error: 'internal' });
  }
}
