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
  plan: Plan;
}

export interface QuotaInfo {
  plan: Plan;
  planLabel: string;
  limit: number;
  used: number;
  left: number;
  /** ISO-мгновение следующего окна (Пн 00:00 МСК) — «обновится …» */
  resetsAt: string;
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

function parseMe(status: number, json: Record<string, unknown>): AuthResult {
  if (status !== 200) {
    const code = typeof json.error === 'string' ? json.error : null;
    const detail = typeof json.detail === 'string' ? json.detail : null;
    return { ok: false, error: errorText(status, code, detail) };
  }
  const user = json.user as AuthUser | undefined;
  const quota = json.quota as QuotaInfo | undefined;
  if (!user?.id || !user.email) return { ok: false, error: 'сервер вернул неожиданный ответ' };
  return {
    ok: true,
    user: { id: user.id, email: user.email, plan: user.plan === 'pro' || user.plan === 'family' ? user.plan : 'lite' },
    quota:
      quota ??
      ({
        plan: user.plan as Plan,
        planLabel: user.plan === 'pro' ? 'PRO' : user.plan === 'family' ? 'Семья' : 'Лайт',
        limit: user.plan === 'pro' ? 5 : user.plan === 'family' ? 25 : 1,
        used: 0,
        left: 0,
        resetsAt: '',
      } satisfies QuotaInfo),
  };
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
