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
 * Анонимные запросы пока не лимитируются (лимит по IP — этап 4). Скан без
 * настроенного DATABASE_URL не блокируется (мягкая деградация).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import postgres from 'postgres';

//<SYNC:auth-core>
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
export type Plan = 'lite' | 'pro' | 'family';

/** Недельные лимиты сканов НА АККАУНТ (финальные тарифы, согласованы 2026-12-01) */
export const PLAN_SCANS_PER_WEEK: Record<Plan, number> = {
  lite: 1, // Лайт 0₽
  pro: 5, // PRO 199₽/мес или 1490₽/год
  family: 25, // Семья 890₽/мес или 8900₽/год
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
 * Ограничение этапа 1: email не верифицируется, поэтому «новый email = новый
 * пробный»; жёсткая привязка к устройству/IP — этап 4.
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
}

export function quotaInfo(
  basePlan: Plan,
  quotaOverride: number | null,
  used: number,
  trialEndsAt: Date | string | null | undefined,
  now: Date = new Date(),
): QuotaInfo {
  const plan = effectivePlan(basePlan, trialEndsAt, now);
  const limit = effectiveQuota(plan, quotaOverride);
  const t = trialDate(trialEndsAt);
  return {
    plan,
    planLabel: PLAN_LABELS_RU[plan],
    basePlan,
    limit,
    used,
    left: Math.max(0, limit - used),
    resetsAt: nextWeekResetIso(now),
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

/** Распознанный продукт с уверенностью модели */
export interface DetectedProduct {
  name: string;
  confidence: 'high' | 'medium';
}

/**
 * Парсит ответ модели. Терпим к формату: принимает и новые объекты
 * {name, confidence}, и старые строки — так ответ старой модели не уронит API.
 */
export function extractProducts(raw: string): DetectedProduct[] {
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
    if (out.length >= 12) break;
  }
  return out;
}

/** Дескриптор выбранного vision-провайдера */
interface VisionProvider {
  kind: 'openai' | 'gemini';
  base?: string;
  key?: string;
  model?: string;
  /** Дополнительные модели для фейловера OpenRouter (поле body.models) —
   *  если основная перегружена (429), роутер сам попробует следующую. */
  fallbackModels?: string[];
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
    return {
      kind: 'openai',
      base: aiBase.replace(/\/+$/, ''),
      key: aiKey,
      model:
        process.env.VISION_MODEL?.trim() || process.env.AI_MODEL?.trim() || '',
    };
  }
  const orKey = process.env.OPENROUTER_API_KEY?.trim();
  if (orKey) {
    // Дефолт — nvidia/nemotron-3.5-super-vl:free: единственная быстрая
    // не-reasoning бесплатная vision-модель без гео-блока Google AI Studio
    // («User location is not supported» — 2026-11-05). gemma-*:free оставлены
    // только фолбэками: из РФ Google их режет.
    return {
      kind: 'openai',
      base: 'https://openrouter.ai/api/v1',
      key: orKey,
      model: process.env.OPENROUTER_MODEL?.trim() || 'nvidia/nemotron-3.5-super-vl:free',
      fallbackModels: ['google/gemma-4-26b-a4b-it:free'],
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
): Promise<DetectedProduct[]> {
  if (!provider.model) {
    throw new Error(
      'VISION_MODEL (или AI_MODEL) не задан — укажи модель провайдера (например, glm-4.5v для z.ai, llama-3.2-11b-vision-instruct для Groq, Qwen/Qwen2.5-VL-7B-Instruct для HuggingFace)',
    );
  }
  const models = [provider.model, ...(provider.fallbackModels ?? [])];
  // Капа на рассуждение — только OpenRouter (унифицированный параметр;
  // прочие OpenAI-совместимые серверы могут споткнуться о незнакомое поле).
  // Урок 2026-11-05: nemotron пишет рассуждение в те же max_tokens, на сложном
  // фото (полный холодильник) переполняла даже 2000 — контент обрезался в
  // пустоту, API отвечал «продукты не найдены». Капа гарантирует место контенту.
  const isOpenRouter = (provider.base ?? '').includes('openrouter.ai');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50_000);
  try {
    let httpFailed: Error | null = null;
    let sawEmptyOk = false; // модель ответила 200, но продуктов не вернула
    for (const model of models) {
      const res = await fetch(`${provider.base}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${provider.key ?? ''}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          // Фейловер OpenRouter: при 429/недоступности основной модели роутер
          // сам повторит запрос со следующей из списка
          ...(provider.fallbackModels?.length ? { models } : {}),
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: SCAN_PROMPT },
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
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 200);
        httpFailed = new Error(`openai-compat ${res.status}: ${detail}`);
        continue; // 429/перегрузка — пробуем следующую модель сами
      }
      const data: unknown = await res.json();
      const msg =
        (data as { choices?: Array<{ message?: { content?: string; reasoning?: unknown } }> })
          ?.choices?.[0]?.message ?? {};
      let products = extractProducts(msg.content ?? '');
      if (products.length === 0 && typeof msg.reasoning === 'string' && msg.reasoning) {
        // Страховка: JSON мог остаться в блоке рассуждения (обрезанный контент)
        products = extractProducts(msg.reasoning);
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

/** Google AI Studio (Gemini Flash) — бесплатный тариф, резервный путь */
async function scanWithGemini(imageDataUrl: string): Promise<DetectedProduct[]> {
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
              parts: [{ text: SCAN_PROMPT }, { inline_data: { mime_type: mime, data: base64 } }],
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
    return extractProducts(text);
  } finally {
    clearTimeout(timer);
  }
}

type Req = IncomingMessage & { method?: string; body?: unknown };

/** CORS для статических зеркал (GitHub Pages): клиент зовёт этот API напрямую */
const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
  const sendJson = (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.end(JSON.stringify(data));
  };

  // Preflight для кросс-доменных запросов с зеркал (должен отвечать 2xx)
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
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

  // ---- Этап 1: недельная квота для владельцев аккаунта (Bearer-токен) ----
  // Анонимные запросы (без Authorization) проходят как раньше — лимит по IP в этапе 4.
  const bearer = bearerFromHeader(req.headers.authorization);
  let quotaCtx: { sql: postgres.Sql; uid: string } | null = null;
  if (bearer) {
    const secret = process.env.SESSION_SECRET?.trim() ?? '';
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
          SELECT u.id, u.email, u.plan, u.quota_override, u.is_blocked, u.trial_ends_at, s.count AS used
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
        // Квота — по ЭФФЕКТИВНОМУ тарифу: активный пробный поднимает Лайт до PRO
        const basePlan = normalizePlan(u.plan);
        const info = quotaInfo(basePlan, u.quota_override, u.used ?? 0, u.trial_ends_at);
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
  }

  try {
    // Без провайдера — 501: клиент понимает этот статус как «демо-режим»
    const provider = visionProvider();
    if (!provider) {
      sendJson(501, { error: 'no_provider' });
      return;
    }

    const products =
      provider.kind === 'openai'
        ? await scanWithOpenAICompat(provider, image)
        : await scanWithGemini(image);
    if (products.length === 0) {
      sendJson(502, { error: 'no_ingredients' });
      return;
    }

    // Скан успешен — списываем один скан недельной квоты (после успеха,
    // чтобы неудачные попытки ИИ не съедали лимит пользователя)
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
    }

    // ingredients — плоские имена (обратная совместимость), products — с уверенностью
    sendJson(200, {
      ingredients: products.map((p) => p.name),
      products,
    });
  } catch (err) {
    sendJson(502, { error: 'scan_failed', detail: errMsg(err) });
  } finally {
    quotaCtx?.sql.end().catch(() => {});
  }
}
