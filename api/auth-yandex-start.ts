/**
 * Vercel serverless function: GET /api/auth-yandex-start — старт входа через Яндекс.
 *
 * 302 на oauth.yandex.ru/authorize с CSRF-подписанной меткой state
 * (см. server/oauth-core.ts). БД не трогает: только подпись и редирект.
 *
 * Env Vercel:
 *   YANDEX_CLIENT_ID      — ClientID приложения oauth.yandex.ru («Веб-сервисы»,
 *                           Redirect URI = https://<api-домен>/api/auth-yandex-callback);
 *   SESSION_SECRET        — тот же секрет, что для Bearer-токенов;
 *   SITE_URL              — (опц.) куда возвращать пользователя, по умолчанию
 *                           https://scanrecipe.ru.
 *
 * Если env не настроены — браузер всё равно попадает на понятную страницу
 * /auth/finish?error=oauth_not_configured (кнопка на сайте видна всегда).
 *
 * ⚠️ Файл самодостаточный: никаких относительных импортов — каноник
 * server/oauth-core.ts продублирован ниже между SYNC-маркерами
 * (node scripts/apply-sync.mjs && node scripts/check-api-sync.mjs).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

//<SYNC:oauth-core>
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** SPA-роут на сайте, куда колбэк возвращает пользователя */
export const OAUTH_FINISH_PATH = '/auth/finish';

/** Свежесть CSRF-метки state: от клика «Войти» до возврата с Яндекса */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;

/** Время жизни одноразового кода oauth_handshake (минуты) */
export const HANDSHAKE_TTL_MINUTES = 5;

/**
 * CSRF-метка для OAuth: `ts36.rand.sig`, где sig = HMAC(secret, 'yandex-oauth:ts:rand').
 * state секретом не является — он про целостность и свежесть, не про анонимность.
 */
export function signOAuthState(secret: string, now: Date = new Date()): string {
  const ts = Math.floor(now.getTime() / 1000).toString(36);
  const rand = randomBytes(12).toString('base64url');
  const sig = createHmac('sha256', secret)
    .update(`yandex-oauth:${ts}:${rand}`)
    .digest('base64url');
  return `${ts}.${rand}.${sig}`;
}

/** true — метка подписана нами и не старше OAUTH_STATE_TTL_MS (часовой запас на сдвиг часов) */
export function verifyOAuthState(state: unknown, secret: string, now: Date = new Date()): boolean {
  if (typeof state !== 'string') return false;
  const parts = state.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
  const [ts, rand, sig] = parts;
  const t = Number.parseInt(ts, 36);
  if (!Number.isFinite(t)) return false;
  const age = Math.floor(now.getTime() / 1000) - t;
  if (age > OAUTH_STATE_TTL_MS / 1000 || age < -3600) return false;
  const expected = createHmac('sha256', secret)
    .update(`yandex-oauth:${ts}:${rand}`)
    .digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Ссылка на согласие Яндекс ID. redirect_uri должен совпадать с приложением
 * на oauth.yandex.ru ДО СИМВОЛА — иначе Яндекса ответит ошибкой.
 */
export function buildAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
  });
  return `https://oauth.yandex.ru/authorize?${q.toString()}`;
}

/** Одноразовый код обмена (256 бит случайности) */
export function newHandshakeCode(): string {
  return randomBytes(32).toString('base64url');
}

export interface YandexProfile {
  /** login/id аккаунта Яндекса (для журналов; в БД не пишем) */
  login: string;
  /** email аккаунта — ключ пользователя СканРецепт */
  email: string;
  /** Отображаемое имя (в UI не используется на этапе 2, резервируем) */
  displayName: string | null;
}

/**
 * Ответ login.yandex.ru/info → профиль | null. Без email вход невозможен
 * (email — ключ аккаунта), это отдельная ошибка no_email на фронтенде.
 */
export function parseYandexProfile(info: unknown): YandexProfile | null {
  if (!info || typeof info !== 'object') return null;
  const o = info as {
    login?: unknown;
    id?: unknown;
    default_email?: unknown;
    emails?: unknown;
    display_name?: unknown;
  };
  const login =
    typeof o.login === 'string' && o.login
      ? o.login
      : typeof o.id === 'string' && o.id
        ? o.id
        : null;
  if (!login) return null;
  let email: string | null = null;
  if (typeof o.default_email === 'string' && o.default_email.includes('@')) {
    email = o.default_email.trim().toLowerCase();
  }
  if (!email && Array.isArray(o.emails)) {
    const first = o.emails.find((e): e is string => typeof e === 'string' && e.includes('@'));
    if (first) email = first.trim().toLowerCase();
  }
  if (!email) return null;
  return {
    login,
    email,
    displayName: typeof o.display_name === 'string' && o.display_name ? o.display_name : null,
  };
}

/** URL возврата на сайт: /auth/finish?code=… или /auth/finish?error=… */
export function finishRedirect(
  siteUrl: string,
  params: { code?: string; error?: string },
): string {
  const base = siteUrl.replace(/\/+$/, '');
  const q = new URLSearchParams();
  if (params.code) q.set('code', params.code);
  if (params.error) q.set('error', params.error);
  const qs = q.toString();
  return `${base}${OAUTH_FINISH_PATH}${qs ? `?${qs}` : ''}`;
}
//</SYNC:oauth-core>

/** URL сайта для возврата после колбэка */
function siteUrl(): string {
  return (process.env.SITE_URL ?? '').trim().replace(/\/+$/, '') || 'https://scanrecipe.ru';
}

/** redirect_uri из фактического хоста запроса (Vercel: x-forwarded-host) */
function callbackUri(req: IncomingMessage): string {
  const h = req.headers;
  const host = (Array.isArray(h['x-forwarded-host']) ? h['x-forwarded-host'][0] : h['x-forwarded-host'])
    ?? (Array.isArray(h.host) ? h.host[0] : h.host)
    ?? 'api.scanrecipe.ru';
  const proto = (Array.isArray(h['x-forwarded-proto']) ? h['x-forwarded-proto'][0] : h['x-forwarded-proto']) ?? 'https';
  return `${proto}://${String(host).slice(0, 100)}/api/auth-yandex-callback`;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const finish = (error: string) => {
    res.statusCode = 302;
    res.setHeader('Location', finishRedirect(siteUrl(), { error }));
    res.setHeader('Cache-Control', 'no-store');
    res.end();
  };

  const clientId = (process.env.YANDEX_CLIENT_ID ?? '').trim();
  const secret = (process.env.SESSION_SECRET ?? '').trim();
  if (!clientId || !secret || secret.length < 32) return finish('oauth_not_configured');
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }

  res.statusCode = 302;
  res.setHeader(
    'Location',
    buildAuthorizeUrl(clientId, callbackUri(req), signOAuthState(secret)),
  );
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}
