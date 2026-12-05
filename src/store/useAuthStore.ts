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
import { initDiarySync, onLogout as diaryOnLogout, syncOnAuth } from '../lib/diary-sync';
import { useAppStore } from './useAppStore';

/**
 * Стор аккаунта (этап 1). Токен живёт в localStorage (см. auth-client),
 * стор держит реактивное состояние для UI: статус, профиль, остаток сканов.
 * Скановое окно — Пн 00:00 МСК; refresh() дёргается после успешного скана.
 *
 * Этап 1.2 (защита): PRO больше НЕ включается переключателем в localStorage —
 * единственный источник правды сервер. После каждого изменения статуса
 * (init/login/register/logout/refresh) эффективный тариф из quota.plan
 * проталкивается в useAppStore (syncProFromServer): пробный ПРО при
 * регистрации и платные тарифы дают quota.plan !== 'lite'.
 *
 * Этап 4 (синхронизация дневника): после успешного init/login/register/refresh
 * дёргается syncOnAuth() — тянет снапшот дневника аккаунта и сливает с
 * локальным (см. lib/diary-sync); при выходе — флаш отложенного push.
 */
interface AuthState {
  /** idle — ещё проверяли токен; loading — запрос идёт; authed/anon — итог */
  status: 'idle' | 'loading' | 'authed' | 'anon';
  user: AuthUser | null;
  quota: QuotaInfo | null;
  /** Остаток гостевых демо-сканов (приходит в ответе /api/scan, см. scan-client) */
  anonQuota: AnonQuota | null;
  error: string | null;
  /** Проверить сохранённый токен при старте приложения */
  init: () => Promise<void>;
  login: (email: string, password: string) => Promise<boolean>;
  register: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  /** Обновить профиль/квоту (после скана, по кнопке) */
  refresh: () => Promise<void>;
  /** Сохранить остаток гостевой квоты из ответа сканера */
  setAnonQuota: (q: AnonQuota | null) => void;
}

/** Гостевая демо-квота (ANON_SCANS_PER_WEEK на сервере) */
export interface AnonQuota {
  left: number;
  limit: number;
  /** ISO-мгновение сброса окна (следующий понедельник МСК) */
  resetsAt: string;
}

/** PRO только с сервера: пробный/платный тариф — isPro, гость и Лайт — нет */
function syncPro(quota: QuotaInfo | null): void {
  useAppStore.getState().syncProFromServer(quota != null && quota.plan !== 'lite');
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'idle',
  user: null,
  quota: null,
  anonQuota: null,
  error: null,

  init: async () => {
    if (!getToken()) {
      set({ status: 'anon', user: null, quota: null, error: null });
      syncPro(null);
      return;
    }
    set({ status: 'loading' });
    const me = await fetchMe();
    if (me) {
      set({ status: 'authed', user: me.user, quota: me.quota, error: null });
      syncPro(me.quota);
      void syncOnAuth(); // этап 4: подтянуть дневник аккаунта в это устройство
    } else {
      set({ status: 'anon', user: null, quota: null, error: null });
      syncPro(null);
    }
  },

  login: async (email, password) => {
    set({ status: 'loading', error: null });
    const res = await apiLogin(email, password);
    if (res.ok) {
      set({ status: 'authed', user: res.user, quota: res.quota, error: null });
      syncPro(res.quota);
      void syncOnAuth(); // этап 4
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
      syncPro(res.quota);
      void syncOnAuth(); // этап 4: гостевые записи уезжают в новый аккаунт
      return true;
    }
    set({ status: 'anon', error: res.error });
    return false;
  },

  logout: () => {
    diaryOnLogout(); // флаш отложенного push — токен ещё на месте
    apiLogout();
    set({ status: 'anon', user: null, quota: null, error: null });
    syncPro(null);
  },

  refresh: async () => {
    const me = await fetchMe();
    if (me) {
      set({ status: 'authed', user: me.user, quota: me.quota, error: null });
      syncPro(me.quota);
      void syncOnAuth(); // этап 4: финал OAuth-входа идёт через refresh();
      // повторные refresh после сканов пропускаются внутри (один pull на токен)
    } else {
      set({ status: 'anon', user: null, quota: null });
      syncPro(null);
    }
  },

  setAnonQuota: (q) => set({ anonQuota: q }),
}));

// Этап 4: подписка на правки дневника включается один раз при загрузке модуля
initDiarySync();
