/**
 * Клиентская цепочка распознавания продуктов по фото.
 *
 * Порядок попыток (первая успешная побеждает):
 *   1) POST /api/scan с того же origin — работает на хостингах с serverless
 *      (Vercel, Netlify);
 *   2) POST на VITE_SCAN_API_URL — адрес внешнего деплоя этого же API,
 *      заданный при сборке зеркала (CORS включён в api/scan.ts и
 *      netlify/functions/scan.ts);
 *   3) OpenRouter прямо из браузера — только если при сборке задан
 *      VITE_OPENROUTER_KEY (⚠️ ключ попадает в публичный бандл: используй
 *      ключ с нулевым кредитным лимитом и только бесплатные модели);
 *   4) ничего не сработало → { ok:false, reason:'unavailable' } — вызывающий
 *      код честно предлагает демо-скан вместо пугающей ошибки.
 *
 * Статусы 404 и 405 означают «статический хостинг без /api» (GitHub Pages
 * отвечает 405 «Method Not Allowed» на любой POST), 501 — «сервер без
 * vision-ключей». Все три считаются «распознавание недоступно» и ведут к
 * следующей попытке, а не к ошибке у пользователя.
 *
 * Этап 1 (аккаунты): если пользователь вошёл (токен в localStorage), все
 * серверные попытки идут с заголовком Authorization: Bearer — сервер считает
 * недельную квоту тарифа. Ответ 429 {error:'quota'} — ЖЁСТКИЙ стоп всей
 * цепочки: нельзя падать в браузерный OpenRouter-ключ, иначе квоту можно
 * обойти. 401 {error:'bad_token'} — токен истёк: чистим его и продолжаем
 * как аноним (пользователь перелогинится в Профиле).
 */

import { apiBase, clearToken, getToken } from './auth-client';

/** Распознанный продукт с уверенностью модели */
export interface DetectedProduct {
  name: string;
  confidence: 'high' | 'medium';
}

/** Тело ошибки серверного эндпоинта: код и поля квитанции квоты */
interface ScanErrBody {
  error?: unknown;
  detail?: unknown;
  planLabel?: unknown;
  limit?: unknown;
  resetsAt?: unknown;
  trial?: { active?: unknown } | null;
  anonLeft?: unknown;
  anonLimit?: unknown;
}

/** Остаток гостевой демо-квоты из ответа сервера (этап 1.2) */
export interface AnonQuotaInfo {
  left: number;
  limit: number;
  resetsAt: string;
}

/** Итог цепочки: ok — список продуктов; иначе причина («демо», «ошибка» или квота) */
export type ScanOutcome =
  | { ok: true; products: DetectedProduct[]; via: string; anon: AnonQuotaInfo | null }
  | { ok: false; reason: 'unavailable' | 'failed'; detail: string | null }
  | {
      ok: false;
      reason: 'quota';
      planLabel: string;
      limit: number;
      resetsAt: string;
      /** Лимит исчерпан в пробный ПРО (не платном тарифе) — для текста в UI */
      trialActive: boolean;
      /** true — квоту исчерпал ГОСТЬ (нет аккаунта) — UI зовёт регистрироваться */
      anon: boolean;
      detail: string | null;
    };

/** Короткий текст для экрана: без сырого JSON провайдера. */
export const SCAN_OUTAGE_DETAIL =
  'Распознавание временно недоступно. Можно попробовать это фото ещё раз.';

/** Сырой ответ провайдера или обёртка openai-compat/openrouter — не для экрана. */
export function looksLikeProviderDump(detail: string | null | undefined): boolean {
  if (!detail) return false;
  return /openai-compat|openrouter\s+\d|Provider returned|content safety|provider_name|is_byok|\{[\s\S]*"error"/i.test(
    detail,
  );
}

/** Пользовательский текст ошибки скана: JSON провайдера заменяем короткой фразой. */
export function publicScanDetail(detail: string | null | undefined): string | null {
  if (!detail) return null;
  if (looksLikeProviderDump(detail)) return SCAN_OUTAGE_DETAIL;
  return detail;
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

/** Таймауты: сервер может сделать два шага (NVIDIA, затем Gemma) в пределах 50 с,
 *  браузер-провайдер — до 60 с. На статическом хостинге /api/scan отвечает 405 сразу. */
const ENDPOINT_TIMEOUT = 55_000;
const DIRECT_TIMEOUT = 60_000;

/** Бесплатные vision-модели OpenRouter — цепочка фолбэков для тестового периода:
 *  если первая модель перегружена или недоступна, роутер сам попробует следующую.
 *  Основная — nvidia/nemotron (см. scanProducts): без гео-блока Google и быстрая;
 *  gemma-*:free из РФ режется Google AI Studio, оставлена запасной. dots-*:free
 *  исключён — reasoning-модель, съедает весь бюджет токенов на рассуждение. */
const FREE_VISION_FALLBACKS = [
  'google/gemma-4-26b-a4b-it:free',
] as const;

/**
 * Парсит ответ модели. Терпим к формату: принимает и объекты {name, confidence},
 * и старые строки; убирает markdown-обёртки ```json … ```.
 */
export function extractProducts(raw: string): DetectedProduct[] {
  if (!raw) return [];
  let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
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

/** Продукты из ответа серверного эндпоинта ({products} или старый {ingredients}) */
function productsFromEndpoint(data: unknown): DetectedProduct[] {
  const d = data as {
    products?: Array<{ name?: unknown; confidence?: unknown }>;
    ingredients?: unknown[];
  };
  const raw: Array<{ name: string; confidence?: string }> =
    Array.isArray(d?.products) && d.products.length > 0
      ? d.products.map((p) => ({
          name: typeof p?.name === 'string' ? p.name : '',
          confidence: typeof p?.confidence === 'string' ? p.confidence : undefined,
        }))
      : (Array.isArray(d?.ingredients) ? d.ingredients : []).map((n) => ({
          name: typeof n === 'string' ? n : '',
        }));
  return raw
    .filter((p) => p.name)
    .map((p) => ({
      name: p.name,
      confidence: p.confidence === 'medium' || p.confidence === 'low' ? 'medium' : 'high',
    }));
}

/** fetch c таймаутом и JSON-телом */
async function postJson(
  url: string,
  body: unknown,
  timeoutMs: number,
  headers: Record<string, string> = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Одна попытка: серверный эндпоинт с контрактом {image} → {products} */
async function tryScanEndpoint(
  url: string,
  dataUrl: string,
  label: string,
): Promise<ScanOutcome> {
  try {
    // Токен аккаунта — только для наших эндпоинтов (не для openrouter напрямую)
    const token = getToken();
    const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const r = await postJson(url, { image: dataUrl }, ENDPOINT_TIMEOUT, authHeaders);
    // 404/405 — статический хостинг (GitHub Pages отдаёт 405 на POST),
    // 501 — сервер без vision-провайдера: честно идём к следующей попытке
    if (r.status === 404 || r.status === 405 || r.status === 501) {
      return { ok: false, reason: 'unavailable', detail: `${label} ${r.status}` };
    }
    if (!r.ok) {
      let code: string | null = null;
      let detail = `${label} ${r.status}`;
      // Тело читаем ОДИН раз (Response одноразовый): код ошибки + поля квоты
      let parsed: ScanErrBody | null = null;
      try {
        parsed = (await r.json()) as ScanErrBody;
        if (typeof parsed?.error === 'string') code = parsed.error;
        if (parsed?.error === 'no_ingredients') detail = 'на фото не удалось найти продукты';
        else if (typeof parsed?.detail === 'string') detail = parsed.detail.slice(0, 160);
        if (parsed?.error === 'scan_failed') detail = publicScanDetail(detail) ?? SCAN_OUTAGE_DETAIL;
      } catch {
        /* тело не JSON (например, html-заглушка хостинга) — остаётся статус */
      }
      // Квота исчерпана — квитанция для UI (цепочку прервёт scanProducts).
      // Этап 1.2: anon_quota — гостевая демо-квота; оба варианта — ЖЁСТКИЙ стоп:
      // браузерный ключ OpenRouter не должен обходить серверную квоту.
      if (r.status === 429 && code === 'quota') {
        return {
          ok: false,
          reason: 'quota',
          planLabel: typeof parsed?.planLabel === 'string' ? parsed.planLabel : 'Лайт',
          limit: typeof parsed?.limit === 'number' ? parsed.limit : 1,
          resetsAt: typeof parsed?.resetsAt === 'string' ? parsed.resetsAt : '',
          trialActive: parsed?.trial?.active === true,
          anon: false,
          detail: null,
        };
      }
      if (r.status === 429 && code === 'anon_quota') {
        return {
          ok: false,
          reason: 'quota',
          planLabel: 'Гость',
          limit: typeof parsed?.anonLimit === 'number' ? parsed.anonLimit : 3,
          resetsAt: typeof parsed?.resetsAt === 'string' ? parsed.resetsAt : '',
          trialActive: false,
          anon: true,
          detail: null,
        };
      }
      // Всплеск запросов с одного адреса (защита сервера) — понятный текст
      if (r.status === 429 && code === 'rate_limited') {
        return {
          ok: false,
          reason: 'failed',
          detail:
            typeof parsed?.detail === 'string'
              ? parsed.detail.slice(0, 160)
              : 'слишком много запросов подряд — подождите пару минут',
        };
      }
      // Гостю нельзя без БД (fail-closed) — не падаем в браузерный провайдер
      if (r.status === 503 && code === 'db_unavailable') {
        return {
          ok: false,
          reason: 'failed',
          detail:
            typeof parsed?.detail === 'string'
              ? parsed.detail.slice(0, 160)
              : 'сервис временно недоступен — попробуйте позже',
        };
      }
      // Токен истёк/неизвестен серверу: забываем и продолжаем как аноним
      if (r.status === 401 && (code === 'bad_token' || code === 'user_not_found')) {
        clearToken();
        return { ok: false, reason: 'unavailable', detail: 'аккаунт: войдите заново в Профиле' };
      }
      // 429 — лимит запросов ИИ: понятный текст вместо сырого ответа провайдера
      if (r.status === 429 || /429|Too many requests|rate.?limit/i.test(detail)) {
        detail = 'сервис распознавания перегружен — попробуйте ещё раз через минуту';
      } else {
        detail = publicScanDetail(detail) ?? detail;
      }
      return { ok: false, reason: 'failed', detail };
    }
    const data = (await r.json()) as {
      products?: Array<{ name?: unknown; confidence?: unknown }>;
      ingredients?: unknown[];
      anon?: { left?: unknown; limit?: unknown; resetsAt?: unknown } | null;
    };
    const products = productsFromEndpoint(data);
    if (products.length === 0) {
      return { ok: false, reason: 'failed', detail: 'на фото не удалось найти продукты' };
    }
    // Остаток гостевой демо-квоты (сервер присылает только гостям)
    let anon: AnonQuotaInfo | null = null;
    if (data?.anon && typeof data.anon === 'object') {
      const a = data.anon;
      if (
        typeof a.left === 'number' &&
        typeof a.limit === 'number' &&
        typeof a.resetsAt === 'string'
      ) {
        anon = { left: Math.max(0, a.left), limit: a.limit, resetsAt: a.resetsAt };
      }
    }
    return { ok: true, products, via: label, anon };
  } catch (e) {
    const raw =
      e instanceof Error ? (e.name === 'AbortError' ? 'сервер не ответил за 55 с' : e.message) : String(e);
    return {
      ok: false,
      reason: 'failed',
      detail: publicScanDetail(raw) ?? raw,
    };
  }
}

/** Одна попытка: OpenRouter напрямую из браузера (CORS открыт, ключ зашит при сборке).
 *  fallbacks — дополнительные бесплатные модели, если основная недоступна. */
async function tryDirectOpenRouter(
  key: string,
  model: string,
  dataUrl: string,
  fallbacks?: readonly string[],
): Promise<ScanOutcome> {
  const models = [model, ...(fallbacks ?? [])].filter((m, i, all) => m && all.indexOf(m) === i);
  let lastFail: ScanOutcome | null = null;
  for (const current of models) {
    try {
      const r = await postJson(
        'https://openrouter.ai/api/v1/chat/completions',
        {
          // Каждый шаг просит свою модель. Второй запрос не должен снова
          // начинаться с NVIDIA в поле model или models.
          model: current,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: SCAN_PROMPT },
                { type: 'image_url', image_url: { url: dataUrl } },
              ],
            },
          ],
          // Капа на рассуждение: nemotron пишет reasoning в те же max_tokens —
          // без капы контент обрезается в пустоту (2026-11-05)
          reasoning: { max_tokens: 1000 },
          max_tokens: 3000,
          temperature: 0.2,
        },
        DIRECT_TIMEOUT,
        { Authorization: `Bearer ${key}`, 'X-Title': 'ScanRecipe' },
      );
      if (!r.ok) {
        let detail = `openrouter ${r.status}`;
        try {
          detail = `openrouter ${r.status}: ${(await r.text()).slice(0, 140)}`;
        } catch {
          /* без тела */
        }
        // 429 — лимит запросов: понятный текст вместо сырого ответа провайдера
        if (r.status === 429 || /429|Too many requests|rate.?limit/i.test(detail)) {
          detail = 'сервис распознавания перегружен — попробуйте ещё раз через минуту';
        } else {
          detail = publicScanDetail(detail) ?? SCAN_OUTAGE_DETAIL;
        }
        lastFail = {
          ok: false,
          reason: r.status === 401 || r.status === 402 || r.status === 403 ? 'unavailable' : 'failed',
          detail,
        };
        if (lastFail.reason === 'unavailable') return lastFail;
        continue;
      }
      const data = (await r.json()) as {
        choices?: Array<{ message?: { content?: string; reasoning?: unknown } }>;
      };
      const msg = data?.choices?.[0]?.message ?? {};
      let products = extractProducts(msg.content ?? '');
      if (products.length === 0 && typeof msg.reasoning === 'string' && msg.reasoning) {
        // Страховка: JSON мог остаться в блоке рассуждения
        products = extractProducts(msg.reasoning);
      }
      if (products.length > 0) {
        return { ok: true, products, via: 'openrouter (браузер)', anon: null };
      }
      lastFail = { ok: false, reason: 'failed', detail: 'модель не вернула список продуктов' };
    } catch (e) {
      const raw =
        e instanceof Error
          ? e.name === 'AbortError'
            ? 'openrouter не ответил за 60 с'
            : e.message
          : String(e);
      lastFail = { ok: false, reason: 'failed', detail: publicScanDetail(raw) ?? raw };
    }
  }
  return lastFail ?? { ok: false, reason: 'failed', detail: SCAN_OUTAGE_DETAIL };
}

/**
 * Вся цепочка. Выполняет попытки по очереди; первый успех возвращает результат,
 * иначе сводка: реальная ошибка (failed) важнее «распознавание недоступно».
 */
export async function scanProducts(dataUrl: string): Promise<ScanOutcome> {
  const attempts: ScanOutcome[] = [];

  // 1) тот же origin
  const sameOrigin = await tryScanEndpoint('/api/scan', dataUrl, 'scan api');
  if (sameOrigin.ok) return sameOrigin;
  // Квота тарифа ИЛИ гостевая демо-квота — финальный вердикт: дальше не идём
  // (браузерный ключ OpenRouter не должен обходить серверную квоту)
  if (sameOrigin.reason === 'quota') return sameOrigin;
  attempts.push(sameOrigin);

  // 2) внешний API, заданный при сборке зеркала
  const alt = (import.meta.env.VITE_SCAN_API_URL as string | undefined)?.trim();
  if (alt) {
    const url = /\/api\/scan\/?$/.test(alt) ? alt : `${alt.replace(/\/+$/, '')}/api/scan`;
    const out = await tryScanEndpoint(url, dataUrl, 'внешний scan api');
    if (out.ok) return out;
    if (out.reason === 'quota') return out;
    attempts.push(out);
  }

  // 3) OpenRouter из браузера — только если ключ зашит при сборке.
  // Бесплатный тариф OpenRouter открыт из РФ без VPN, без карты:
  // ~50 сканов/сутки на бесплатных моделях — хватает на время тестирования.
  // Передаём массив моделей: если первая занята/недоступна, OpenRouter сам
  // попробует следующую бесплатную vision-модель.
  const key = (import.meta.env.VITE_OPENROUTER_KEY as string | undefined)?.trim();
  if (key) {
    const configured = (import.meta.env.VITE_OPENROUTER_MODEL as string | undefined)?.trim();
    // Дефолт — nemotron: без гео-блока Google AI Studio (gemma-*:free из РФ режутся)
    const model = configured || 'nvidia/nemotron-3.5-super-vl:free';
    const out = await tryDirectOpenRouter(key, model, dataUrl, configured ? undefined : FREE_VISION_FALLBACKS);
    if (out.ok) return out;
    attempts.push(out);
  }

  const failed = attempts.find((a) => !a.ok && a.reason === 'failed');
  return failed ?? { ok: false, reason: 'unavailable', detail: null };
}

export interface ReceiptQuota {
  left: number;
  limit: number;
  resetsAt: string;
}

/**
 * Распознавание кассового чека. Отдельный адрес /api/scan-receipt: старый сервер
 * без режима чека ответит 404 и не спишет обычный скан продуктов.
 */
export async function scanReceipt(
  dataUrl: string,
): Promise<ScanOutcome & { receipt?: ReceiptQuota }> {
  const token = getToken();
  if (!token) return { ok: false, reason: 'failed', detail: 'войдите в аккаунт, чтобы сканировать чек' };
  // Тот же сервер, что ведёт аккаунт и квоту
  const url = `${apiBase()}/api/scan-receipt`;
  let res: Response;
  try {
    res = await postJson(url, { image: dataUrl }, ENDPOINT_TIMEOUT, { Authorization: `Bearer ${token}` });
  } catch (err) {
    const timeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      reason: 'failed',
      detail: timeout ? 'сервер не ответил за 55 с' : 'нет связи с сервером распознавания',
    };
  }
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    return { ok: false, reason: 'unavailable', detail: null };
  }
  const data = (await res.json().catch(() => ({}))) as ScanErrBody & {
    mode?: string;
    receipt?: ReceiptQuota;
  };
  if (res.status === 429 && data.error === 'quota') {
    return {
      ok: false,
      reason: 'quota',
      planLabel: typeof data.planLabel === 'string' ? data.planLabel : 'Лайт',
      limit: typeof data.limit === 'number' ? data.limit : 1,
      resetsAt: typeof data.resetsAt === 'string' ? data.resetsAt : '',
      trialActive: data.trial?.active === true,
      anon: false,
      detail: null,
    };
  }
  if (res.status === 401) {
    return { ok: false, reason: 'failed', detail: 'сессия истекла — войдите в аккаунт заново' };
  }
  if (!res.ok || data.mode !== 'receipt') {
    let detail =
      data.error === 'no_ingredients'
        ? 'в чеке не нашлось продуктов'
        : typeof data.detail === 'string'
          ? data.detail.slice(0, 160)
          : `скан чека ${res.status}`;
    if (data.error !== 'rate_limited' && (res.status === 429 || /429|Too many requests|rate.?limit/i.test(detail))) {
      detail = 'сервис распознавания перегружен — попробуйте ещё раз через минуту';
    } else if (data.error === 'scan_failed' || looksLikeProviderDump(detail)) {
      detail = publicScanDetail(detail) ?? SCAN_OUTAGE_DETAIL;
    }
    return { ok: false, reason: 'failed', detail };
  }
  const products = productsFromEndpoint(data);
  if (products.length === 0) return { ok: false, reason: 'failed', detail: 'в чеке не нашлось продуктов' };
  return { ok: true, products, via: url, anon: null, receipt: data.receipt };
}
