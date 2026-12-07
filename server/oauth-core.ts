/**
 * Каноник этапа 2 «OAuth»: вход через Яндекс (Яндекс ID).
 *
 * Поток (без cookie — домены scanrecipe.ru и api.scanrecipe.ru разные, cookie
 * там ненадёжны, поэтому всё передаётся в URL с HMAC-подписью):
 *   1. GET /api/auth-yandex-start → 302 на oauth.yandex.ru/authorize
 *      с CSRF-меткой state = ts.rand.HMAC(secret, 'yandex-oauth:ts:rand').
 *   2. Яндекс возвращает code+state на /api/auth-yandex-callback (redirect_uri
 *      совпадает с зарегистрированным в приложении на oauth.yandex.ru).
 *      Колбэк: проверяет state, обменивает code на access_token, читает
 *      профиль login.yandex.ru/info, находит/создаёт пользователя (email —
 *      ключ аккаунта, как и при регистрации по email), сохраняет в
 *      oauth_handshake ОДНОРАЗОВЫЙ код (5 минут) и 302 на
 *      /auth/finish?code=… на сайте.
 *   3. Фронт POST /api/auth-exchange {code} → атомарно забирает код из
 *      oauth_handshake и получает обычный Bearer (как после login).
 *
 * ⚠️ ПРАВИЛО ПРОЕКТА (см. DEPLOY.md): serverless-функции Vercel (api/*.ts)
 * собираются как самодостаточные ESM — относительные импорты туда тащат
 * FUNCTION_INVOCATION_FAILED. Поэтому каноник ДУБЛИРУЕТСЯ в api/auth-yandex.ts
 * (одна функция на /api/auth-yandex-start и /api/auth-yandex-callback — лимит
 * Hobby ≤ 12 функций) и api/auth-exchange.ts между маркерами
 * //<SYNC:oauth-core> … //</SYNC:oauth-core>. После правки этого файла:
 *   node scripts/apply-sync.mjs && node scripts/check-api-sync.mjs
 *   node scripts/test-oauth.mjs
 * Импорт node:crypto живёт ВНЕ блока (как в auth-core); apply-sync сам добавляет
 * его в SYNC-блок api-копии, если в файле ещё нет crypto-импорта.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

//<SYNC:oauth-core>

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
