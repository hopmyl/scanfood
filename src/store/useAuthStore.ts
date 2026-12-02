import { create } from 'zustand';
import {
  fetchMe,
  getToken,
  login as apiLogin,
  logout as apiLogout,
  register as apiRegister,
  type AuthUser,
  type QuotaInfo,
} from '../lib/auth-client';

/**
 * Стор аккаунта (этап 1). Токен живёт в localStorage (см. auth-client),
 * стор держит реактивное состояние для UI: статус, профиль, остаток сканов.
 * Скановое окно — Пн 00:00 МСК; refresh() дёргается после успешного скана.
 */
interface AuthState {
  /** idle — ещё проверяли токен; loading — запрос идёт; authed/anon — итог */
  status: 'idle' | 'loading' | 'authed' | 'anon';
  user: AuthUser | null;
  quota: QuotaInfo | null;
  error: string | null;
  /** Проверить сохранённый токен при старте приложения */
  init: () => Promise<void>;
  login: (email: string, password: string) => Promise<boolean>;
  register: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  /** Обновить профиль/квоту (после скана, по кнопке) */
  refresh: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'idle',
  user: null,
  quota: null,
  error: null,

  init: async () => {
    if (!getToken()) {
      set({ status: 'anon', user: null, quota: null, error: null });
      return;
    }
    set({ status: 'loading' });
    const me = await fetchMe();
    if (me) set({ status: 'authed', user: me.user, quota: me.quota, error: null });
    else set({ status: 'anon', user: null, quota: null, error: null });
  },

  login: async (email, password) => {
    set({ status: 'loading', error: null });
    const res = await apiLogin(email, password);
    if (res.ok) {
      set({ status: 'authed', user: res.user, quota: res.quota, error: null });
      return true;
    }
    set({ status: 'anon', error: res.error });
    return false;
  },

  register: async (email, password) => {
    set({ status: 'loading', error: null });
    const res = await apiRegister(email, password);
    if (res.ok) {
      set({ status: 'authed', user: res.user, quota: res.quota, error: null });
      return true;
    }
    set({ status: 'anon', error: res.error });
    return false;
  },

  logout: () => {
    apiLogout();
    set({ status: 'anon', user: null, quota: null, error: null });
  },

  refresh: async () => {
    const me = await fetchMe();
    if (me) set({ status: 'authed', user: me.user, quota: me.quota, error: null });
    else set({ status: 'anon', user: null, quota: null });
  },
}));
