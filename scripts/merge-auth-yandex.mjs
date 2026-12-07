#!/usr/bin/env node
/**
 * Разовое объединение api/auth-yandex-start.ts + api/auth-yandex-callback.ts
 * → api/auth-yandex.ts (лимит Hobby-плана Vercel: ≤ 12 Serverless Functions,
 * запрос владельца 2026-12-07).
 *
 * SYNC-блоки берутся из callback-файла КАК ЕСТЬ (последовательность байт,
 * никакой перефразировки), хендлеры переименовываются в callbackHandler /
 * startHandler, в конец добавляется диспетчер detectRoute + export default.
 *
 *   node scripts/merge-auth-yandex.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cbPath = join(ROOT, 'api', 'auth-yandex-callback.ts');
const stPath = join(ROOT, 'api', 'auth-yandex-start.ts');
const outPath = join(ROOT, 'api', 'auth-yandex.ts');

const cb = readFileSync(cbPath, 'utf8');
const st = readFileSync(stPath, 'utf8');

const DEFAULT_RE =
  /^export default async function handler\(req: IncomingMessage, res: ServerResponse\): Promise<void> \{$/m;
const IMPORT_LINE = "import type { IncomingMessage, ServerResponse } from 'node:http';";

/* ---------- callback: от первого import до EOF, default → callbackHandler ---------- */
if (!DEFAULT_RE.test(cb)) throw new Error('callback: не найден export default handler');
if (!cb.includes(IMPORT_LINE)) throw new Error('callback: не найден import type IncomingMessage');
let callbackBody = cb.slice(cb.indexOf(IMPORT_LINE));
callbackBody = callbackBody.replace(DEFAULT_RE, 'async function callbackHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {');
if (callbackBody === cb.slice(cb.indexOf(IMPORT_LINE))) throw new Error('callback: rename не сработал');

/* ---------- start: от export default до EOF, default → startHandler ---------- */
const stDefault = st.search(DEFAULT_RE);
if (stDefault === -1) throw new Error('start: не найден export default handler');
let startTail = st.slice(stDefault).replace(
  DEFAULT_RE,
  'async function startHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {',
);

/* ---------- шапка и диспетчер ---------- */
const header = `/**
 * Vercel serverless function: GET /api/auth-yandex — вход через Яндекс ID.
 *
 * ОДИН обработчик на два публичных URL: лимит Hobby-плана Vercel — не больше
 * 12 Serverless Functions, а в api/ стало 14 (запрошено владельцем
 * 2026-12-07). Оба старых адреса работают через rewrites в vercel.json:
 *   /api/auth-yandex-start    → /api/auth-yandex?route=start
 *   /api/auth-yandex-callback → /api/auth-yandex?route=callback
 * redirect_uri в приложении oauth.yandex.ru менять НЕ нужно: Яндекс по-
 * прежнему возвращает пользователя на /api/auth-yandex-callback.
 *
 *   route=start → 302 на oauth.yandex.ru/authorize с CSRF-меткой state
 *     (state = ts.rand.HMAC(secret, 'yandex-oauth:ts:rand'), см.
 *     server/oauth-core.ts). БД не трогает: только подпись и редирект.
 *   route=callback → возврат с Яндекса (?code&state): проверка state →
 *     обмен code на access_token → профиль (login.yandex.ru/info) →
 *     находим/создаём пользователя (без пароля, провайдер 'yandex', пробный
 *     ПРО 7 дней как при обычной регистрации) → одноразовый код (5 мин) в
 *     oauth_handshake → 302 на SITE_URL/auth/finish?code=… . Сам Bearer-токен
 *     в URL не попадает: фронт меняет код через /api/auth-exchange.
 *
 * Какой из двух URL пришёл — detectRoute() (см. комментарий у функции):
 * переписанный ?route=, оригинальный путь (req.url / x-vercel-rewrite),
 * fallback по ?code от Яндекса.
 *
 * Env Vercel:
 *   DATABASE_URL           — Postgres; нужен только колбэку (error=db_not_configured);
 *   SESSION_SECRET         — HMAC-секрет токенов и state;
 *   YANDEX_CLIENT_ID / YANDEX_CLIENT_SECRET — приложение oauth.yandex.ru;
 *   SITE_URL               — (опц.) сайт для возврата, по умолчанию scanrecipe.ru.
 *
 * ⚠️ Файл самодостаточный: никаких относительных импортов (урок
 * FUNCTION_INVOCATION_FAILED) — каноники server/auth-core.ts и
 * server/oauth-core.ts продублированы ниже между SYNC-маркерами; после правок
 *   node scripts/apply-sync.mjs && node scripts/check-api-sync.mjs.
 */

`;

const dispatch = `
/* ==================== Диспетчер: start или callback ==================== */

/**
 * Лимит Hobby-плана Vercel — 12 функций (запрошено владельцем 2026-12-07):
 * два публичных URL ведут в один обработчик. Детект — от самого надёжного
 * признака к дешёвому fallback:
 *   1) путь в req.url (часть слоёв Vercel отдаёт функции оригинальный путь);
 *   2) ?route=start|callback — так их переписывают rewrites в vercel.json;
 *   3) заголовок x-vercel-rewrite (оригинальный путь при internal rewrite);
 *   4) ?code в запросе — так отвечает только Яндекс (это колбэк);
 *   5) ничего из перечисленного — считаем стартом (безопасный редирект).
 */
function detectRoute(req: IncomingMessage): 'start' | 'callback' {
  const url = new URL(req.url ?? '/', 'https://localhost');
  if (url.pathname.endsWith('/api/auth-yandex-start')) return 'start';
  if (url.pathname.endsWith('/api/auth-yandex-callback')) return 'callback';

  const route = url.searchParams.get('route');
  if (route === 'start' || route === 'callback') return route;

  const orig = req.headers['x-vercel-rewrite'];
  const origStr = Array.isArray(orig) ? orig[0] : orig;
  if (typeof origStr === 'string') {
    if (origStr.includes('auth-yandex-start')) return 'start';
    if (origStr.includes('auth-yandex-callback')) return 'callback';
  }

  if (url.searchParams.has('code')) return 'callback';
  return 'start';
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (detectRoute(req) === 'start') return startHandler(req, res);
  return callbackHandler(req, res);
}
`;

writeFileSync(outPath, header + callbackBody.trimEnd() + '\n' + startTail.trimEnd() + '\n' + dispatch, 'utf8');
console.log(`api/auth-yandex.ts создан: ${(header.length + callbackBody.length + startTail.length + dispatch.length)} байт`);
console.log('Дальше вручную: git rm api/auth-yandex-start.ts api/auth-yandex-callback.ts');
