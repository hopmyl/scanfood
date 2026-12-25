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
  /** ISO конца платной подписки или null (Лайт/истёкшая/старый деплой) */
  paidUntil: string | null;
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

/** База API: '' (same-origin) или внешний деплой из сборки зеркала.
 *  Экспорт: используется и модулем синхронизации дневника (diary-sync). */
export function apiBase(): string {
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
      return detail ?? 'ссылка устарела или уже использована — попробуйте ещё раз';
    case 'wrong_password':
      return 'неверный пароль';
    case 'confirm_required':
      return 'подтвердите удаление галочкой';
    case 'yandex_no_password':
      return 'вход через Яндекс — пароля у этого аккаунта нет';
    case 'billing_not_configured':
      return 'оплата ещё настраивается на сервере — скоро заработает';
    case 'bad_product':
      return detail ?? 'тариф недоступен — обновите страницу и выберите снова';
    case 'yookassa_failed':
      return detail ?? 'платёжный сервис не ответил — попробуйте ещё раз';
    case 'robokassa_not_configured':
      return detail ?? 'оплата ещё настраивается на сервере — скоро заработает';
    case 'email_required':
      return detail ?? 'для чека нужен email аккаунта';
    case 'pay_failed':
      return detail ?? 'не удалось создать платёж — попробуйте ещё раз';
    case 'family_required':
      return detail ?? 'нужен тариф PRO Семья';
    case 'family_full':
      return detail ?? 'в семье уже максимум участников';
    case 'invite_used':
      return detail ?? 'код уже использован';
    case 'invite_invalid':
      return detail ?? 'код недействителен или устарел — попросите новый';
    case 'in_family':
      return detail ?? 'вы уже состоите в семье';
    case 'in_family_owner':
      return 'это код вашей собственной семьи';
    case 'not_in_family':
      return 'вы не состоите в семье';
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
        paidUntil: typeof quotaRaw.paidUntil === 'string' ? quotaRaw.paidUntil : null,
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
        paidUntil: null,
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

/* ==================== Сброс пароля (баг-репорт 2026-12-05 №3) ====================
 *
 * Стандартный флоу вместо mailto: форма → POST /api/auth action=reset_request →
 * сервер шлёт письмо со ссылкой /auth/reset?token=… (письмо — через RESEND_API_KEY
 * на сервере; пока ключ не задан, ответ придёт sent=false и в форме показывается
 * fallback на support@scanrecipe.ru). Ссылка одноразовая: сброс меняет хеш пароля,
 * и подпись токена перестаёт совпадать.
 */

export type ResetRequestResult =
  | { ok: true; sent: boolean; mailConfigured: boolean }
  | { ok: false; error: string };

/** Просьба прислать письмо со ссылкой сброса. Ответ не раскрывает,
 *  существует ли аккаунт — текст ответа одинаков для любого email. */
export async function requestPasswordReset(email: string): Promise<ResetRequestResult> {
  const { status, json } = await postJson('/api/auth', { action: 'reset_request', email });
  if (status === 200 && json.ok === true) {
    return {
      ok: true,
      sent: json.sent === true,
      mailConfigured: json.mailConfigured === true,
    };
  }
  const code = typeof json.error === 'string' ? json.error : null;
  const detail = typeof json.detail === 'string' ? json.detail : null;
  return { ok: false, error: errorText(status, code, detail) };
}

/** Установка нового пароля по токену из письма. Токен одноразовый. */
export async function resetPassword(token: string, password: string): Promise<{ ok: boolean; error?: string }> {
  const { status, json } = await postJson('/api/auth', { action: 'reset_confirm', token, password });
  if (status === 200 && json.ok === true) return { ok: true };
  const code = typeof json.error === 'string' ? json.error : null;
  const detail = typeof json.detail === 'string' ? json.detail : null;
  return { ok: false, error: errorText(status, code, detail) };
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

/* ==================== Личный кабинет (/api/account) ==================== */

export interface NotifSettings {
  /** Подсказки о запасах (что скоро испортится) */
  pantry: boolean;
  /** Изменения списка покупок */
  shopping: boolean;
  /** Статус подписки и новости сервиса */
  pro: boolean;
}

export interface FamilyMember {
  /** id пользователя (нужен владельцу для family-remove) */
  userId: string;
  /** Маскированный email: d***@example.com */
  email: string;
  joinedAt: string;
}

export interface FamilyInfo {
  role: 'owner' | 'member' | null;
  /** Активный код приглашения (только для владельца) */
  invite: { code: string; expiresAt: string } | null;
  members: FamilyMember[];
  max: number;
}

export interface CabinetData {
  user: { id: string; email: string; provider: 'email' | 'yandex'; createdAt: string };
  quota: QuotaInfo;
  notif: NotifSettings;
  family: FamilyInfo;
}

/** POST с Bearer-токеном (действия кабинета) */
async function postAuth(
  path: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const token = getToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const r = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: r.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function parseFamily(v: unknown): FamilyInfo {
  const def: FamilyInfo = { role: null, invite: null, members: [], max: 4 };
  if (!v || typeof v !== 'object') return def;
  const o = v as Record<string, unknown>;
  const role = o.role === 'owner' || o.role === 'member' ? o.role : null;
  const members = Array.isArray(o.members)
    ? o.members
        .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
        .map((m) => ({
          userId: typeof m.userId === 'string' ? m.userId : '',
          email: typeof m.email === 'string' ? m.email : '***',
          joinedAt: typeof m.joinedAt === 'string' ? m.joinedAt : '',
        }))
    : [];
  let invite: FamilyInfo['invite'] = null;
  if (o.invite && typeof o.invite === 'object') {
    const iv = o.invite as Record<string, unknown>;
    if (typeof iv.code === 'string' && typeof iv.expiresAt === 'string') {
      invite = { code: iv.code, expiresAt: iv.expiresAt };
    }
  }
  return {
    role,
    invite,
    members,
    max: typeof o.max === 'number' && Number.isFinite(o.max) ? o.max : 4,
  };
}

function parseCabinet(status: number, json: Record<string, unknown>): CabinetData | string {
  if (status !== 200) {
    const code = typeof json.error === 'string' ? json.error : null;
    const detail = typeof json.detail === 'string' ? json.detail : null;
    if (status === 401) clearToken();
    return errorText(status, code, detail);
  }
  const user = json.user as Record<string, unknown> | undefined;
  if (!user || typeof user.id !== 'string' || typeof user.email !== 'string') {
    return 'сервер вернул неожиданный ответ';
  }
  const me = parseMe(status, json); // переиспользуем разбор quota
  if (!me.ok) return me.error;
  return {
    user: {
      id: user.id,
      email: user.email,
      provider: user.provider === 'yandex' ? 'yandex' : 'email',
      createdAt: typeof user.createdAt === 'string' ? user.createdAt : '',
    },
    quota: me.quota,
    notif: parseNotif(json.notif),
    family: parseFamily(json.family),
  };
}

function parseNotif(v: unknown): NotifSettings {
  const def = { pantry: true, shopping: true, pro: true };
  if (!v || typeof v !== 'object') return def;
  const o = v as Record<string, unknown>;
  return {
    pantry: typeof o.pantry === 'boolean' ? o.pantry : true,
    shopping: typeof o.shopping === 'boolean' ? o.shopping : true,
    pro: typeof o.pro === 'boolean' ? o.pro : true,
  };
}

/** Данные кабинета по сохранённому токену; null — не вошёл/сеть недоступна */
export async function fetchCabinet(): Promise<{ data: CabinetData } | { error: string } | null> {
  const token = getToken();
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const r = await fetch(`${apiBase()}/api/account`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    const json = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = parseCabinet(r.status, json);
    if (typeof parsed === 'string') return { error: parsed };
    return { data: parsed };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Действие кабинета: смена пароля, удаление аккаунта, уведомления, семья */
export async function accountAction(
  body: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; json: Record<string, unknown> }> {
  const { status, json } = await postAuth('/api/account', body);
  if (status === 200) return { ok: true, json };
  const code = typeof json.error === 'string' ? json.error : null;
  const detail = typeof json.detail === 'string' ? json.detail : null;
  if (status === 401 && (code === 'bad_token' || code === 'user_not_found')) clearToken();
  return { ok: false, error: errorText(status, code, detail), json };
}

/* ==================== Оплата (этап 2, Robokassa) ==================== */

export type PayProduct = 'pro_month' | 'pro_year' | 'family_month' | 'family_year';

export type PayResult =
  | { ok: true; confirmationUrl: string }
  | { ok: false; error: string };

/**
 * Создать платёж Robokassa для тарифа: сервер вернёт ссылку на страницу оплаты
 * (confirmationUrl), браузер уходит на неё целиком, после оплаты возвращается
 * на /pro?pay=done. Тариф включает Result URL Robokassa (см. /api/pay-robokassa-result).
 * ЮKassa /api/pay и её вебхук остаются на сервере для старых платежей.
 */
export async function createPayment(product: PayProduct): Promise<PayResult> {
  const { status, json } = await postAuth('/api/pay-robokassa', { product });
  if (status === 200 && typeof json.confirmationUrl === 'string') {
    return { ok: true, confirmationUrl: json.confirmationUrl };
  }
  const code = typeof json.error === 'string' ? json.error : null;
  const detail = typeof json.detail === 'string' ? json.detail : null;
  if (status === 401 && (code === 'bad_token' || code === 'user_not_found')) clearToken();
  return { ok: false, error: errorText(status, code, detail) };
}
