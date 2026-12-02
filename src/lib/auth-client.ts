/**
 * Клиент аккаунтов СканРецепт (этап 1): email+пароль, Bearer-токен в localStorage.
 *
 * API тот же, что у сканера: same-origin /api/auth, а на статических зеркалах
 * (GitHub Pages) — внешний адрес из VITE_SCAN_API_URL. Токен — HMAC-подпись
 * от {uid, exp: 30 дней}: храним в localStorage, шлём в Authorization: Bearer.
 *
 * Ошибки сервера маппятся на понятный русский текст — вызывающий код показывает
 * их как есть, без разбора кодов.
 */

export type Plan = 'lite' | 'pro' | 'family';

export interface AuthUser {
  id: string;
  email: string;
  /** Тариф, записанный в БД (без учёта пробного) */
  plan: Plan;
}

/** Состояние пробного ПРО (7 дней при регистрации) */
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
  /** Тариф из БД */
  basePlan: Plan;
  limit: number;
  used: number;
  left: number;
  /** ISO-мгновение следующего окна (Пн 00:00 МСК) — «обновится …» */
  resetsAt: string;
  /** null — пробных не было; после окончания active=false (показываем «истёк») */
  trial: TrialInfo | null;
}

export type AuthResult =
  | { ok: true; user: AuthUser; quota: QuotaInfo }
  | { ok: false; error: string };

const TOKEN_KEY = 'sr_auth_token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* приватный режим — аккаунт не сохранится между сессиями */
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* пусто */
  }
}

/** База API: '' (same-origin) или внешний деплой из сборки зеркала */
function apiBase(): string {
  const alt = (import.meta.env.VITE_SCAN_API_URL as string | undefined)?.trim();
  if (!alt) return '';
  return alt.replace(/\/+$/, '').replace(/\/api\/(scan|auth|barcode)$/i, '');
}

/** Текст ошибки API для пользователя */
function errorText(status: number, code: string | null, detail: string | null): string {
  switch (code) {
    case 'email_taken':
      return 'такой email уже зарегистрирован';
    case 'bad_credentials':
      return 'неверный email или пароль';
    case 'blocked':
      return 'аккаунт заблокирован — напишите нам, разберёмся';
    case 'db_not_configured':
      return 'аккаунты ещё настраиваются на сервере — скоро заработает';
    case 'session_secret_not_set':
      return 'аккаунты ещё настраиваются на сервере — скоро заработает';
    case 'bad_request':
      return detail ?? 'проверьте email и пароль (от 8 символов, буквы и цифры)';
    case 'bad_token':
      clearToken();
      return 'вход устарел — войдите заново';
    case 'user_not_found':
      clearToken();
      return 'вход устарел — войдите заново';
    case 'signup_limit':
      return detail ?? 'с этого адреса сегодня уже создано несколько аккаунтов — попробуйте завтра';
    case 'rate_limited':
      return detail ?? 'слишком много попыток — подождите несколько минут';
    case 'account_locked':
      return detail ?? 'слишком много неверных паролей — вход временно заблокирован';
    case 'bad_code':
      return detail ?? 'ссылка входа устарела — попробуйте войти заново';
    default:
      return status >= 500 ? 'сервер временно недоступен — попробуйте позже' : 'не получилось, попробуйте ещё раз';
  }
}

async function postJson(path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const r = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: r.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function normalizePlan(v: unknown): Plan {
  return v === 'pro' || v === 'family' ? v : 'lite';
}

function planLabel(p: Plan): string {
  return p === 'pro' ? 'PRO' : p === 'family' ? 'Семья' : 'Лайт';
}

/** Осторожно достаём trial из ответа сервера (чужой/битый — null) */
function parseTrial(v: unknown): TrialInfo | null {
  if (!v || typeof v !== 'object') return null;
  const t = v as { active?: unknown; endsAt?: unknown; daysLeft?: unknown };
  if (typeof t.endsAt !== 'string' || Number.isNaN(new Date(t.endsAt).getTime())) return null;
  return {
    active: t.active === true,
    endsAt: t.endsAt,
    daysLeft: typeof t.daysLeft === 'number' && Number.isFinite(t.daysLeft) ? Math.max(0, Math.floor(t.daysLeft)) : 0,
  };
}

function parseMe(status: number, json: Record<string, unknown>): AuthResult {
  if (status !== 200) {
    const code = typeof json.error === 'string' ? json.error : null;
    const detail = typeof json.detail === 'string' ? json.detail : null;
    return { ok: false, error: errorText(status, code, detail) };
  }
  const user = json.user as AuthUser | undefined;
  const quotaRaw = json.quota as Record<string, unknown> | undefined;
  if (!user?.id || !user.email) return { ok: false, error: 'сервер вернул неожиданный ответ' };
  const basePlan = normalizePlan(user.plan);
  const quota: QuotaInfo = quotaRaw
    ? {
        plan: normalizePlan(quotaRaw.plan),
        planLabel: typeof quotaRaw.planLabel === 'string' ? quotaRaw.planLabel : planLabel(normalizePlan(quotaRaw.plan)),
        basePlan: normalizePlan(quotaRaw.basePlan ?? basePlan),
        limit: typeof quotaRaw.limit === 'number' ? quotaRaw.limit : 0,
        used: typeof quotaRaw.used === 'number' ? quotaRaw.used : 0,
        left: typeof quotaRaw.left === 'number' ? quotaRaw.left : 0,
        resetsAt: typeof quotaRaw.resetsAt === 'string' ? quotaRaw.resetsAt : '',
        trial: parseTrial(quotaRaw.trial),
      }
    : // Сервер не прислал квоту (старый деплой): локальная оценка по тарифу
      {
        plan: basePlan,
        planLabel: planLabel(basePlan),
        basePlan,
        limit: basePlan === 'pro' ? 5 : basePlan === 'family' ? 25 : 1,
        used: 0,
        left: 0,
        resetsAt: '',
        trial: null,
      };
  return { ok: true, user: { id: user.id, email: user.email, plan: basePlan }, quota };
}

/** Регистрация: успех → токен сохранён */
export async function register(email: string, password: string): Promise<AuthResult> {
  const { status, json } = await postJson('/api/auth', { action: 'register', email, password });
  const res = parseMe(status, json);
  if (res.ok && typeof json.token === 'string') setToken(json.token);
  return res;
}

/** Вход: успех → токен сохранён */
export async function login(email: string, password: string): Promise<AuthResult> {
  const { status, json } = await postJson('/api/auth', { action: 'login', email, password });
  const res = parseMe(status, json);
  if (res.ok && typeof json.token === 'string') setToken(json.token);
  return res;
}

/**
 * Вход через Яндекс (этап 2): обмен одноразового кода из URL /auth/finish?code=…
 * на обычную сессию. Ответ совпадает с login/register — токен так же сохраняется.
 */
export async function exchangeOAuthCode(code: string): Promise<AuthResult> {
  const { status, json } = await postJson('/api/auth-exchange', { code });
  const res = parseMe(status, json);
  if (res.ok && typeof json.token === 'string') setToken(json.token);
  return res;
}

/**
 * Старт входа через Яндекс: браузер уходит на oauth.yandex.ru, там
 * подтверждает аккаунт и возвращается на /auth/finish?code=… (см. колбэк
 * api/auth-yandex-callback.ts). Обычный <a>, не fetch — переход верхнего уровня.
 */
export function yandexStartUrl(): string {
  return `${apiBase()}/api/auth-yandex-start`;
}

/** Текущий профиль по сохранённому токену (или null — не вошёл/токен истёк) */
export async function fetchMe(): Promise<{ user: AuthUser; quota: QuotaInfo } | null> {
  const token = getToken();
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const r = await fetch(`${apiBase()}/api/auth`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    const json = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (r.status !== 200) {
      if (r.status === 401) clearToken();
      return null;
    }
    const res = parseMe(r.status, json);
    return res.ok ? { user: res.user, quota: res.quota } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Выход: токен stateless — просто забываем его на клиенте */
export function logout(): void {
  clearToken();
}
