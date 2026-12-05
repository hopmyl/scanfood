/**
 * Синхронизация дневника и плана между устройствами (этап 4).
 *
 * Модель: локальные данные (localStorage, useAppStore) остаются источником UX —
 * сайт работает без сети и без аккаунта. Сервер (/api/diary) — зеркало аккаунта:
 *
 *  - PUSH: после каждого изменения дневника (добавили/удалили/перенесли запись,
 *    сменили цель калорий) с дебаунсом ~2.5 с уходит ПОЛНЫЙ текущий список —
 *    сервер атомарно заменяет им прежний снапшот. Удаления и правки
 *    переносятся сами, отдельной логики «дельты» не нужно.
 *  - PULL: при входе (login/register/init/refresh с новым токеном) забираем
 *    снапшот аккаунта и сливаем с локальным: union по id записи; конфликт
 *    одной записи — у кого новее updatedAt (старые записи без метки —
 *    остаётся локальная копия). Пустой локальный дневник = новое устройство:
 *    целиком восстанавливаем дневник и цель калорий из аккаунта.
 *  - Гость → аккаунт: гостевые записи при входе сливаются и отправляются
 *    в аккаунт одним объединённым снапшотом.
 *
 * Всё фоновое и не блокирует интерфейс: ошибка сети — отложенный повтор
 * через 30 с, следующий шаг всегда возьмёт свежее состояние стора.
 * Лимиты сервера: не больше 3000 записей на аккаунт.
 */

import { apiBase, getToken } from './auth-client';
import { useAppStore, type DiaryEntry } from '../store/useAppStore';

const PUSH_DEBOUNCE_MS = 2500;
const PUSH_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_TARGET = 10_000;
const MIN_TARGET = 800;

/** Токен, с которым последний раз тянули снапшот (одно тягание на вход) */
let lastPulledToken: string | null = null;

/** JSON последнего УСПЕШНОГО push — чтобы не слать одно и то же дважды */
let lastPushedJson = '';

let pushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** Изменения, внесённые слиянием с сервера, — их не отправляем обратно */
let applyingServer = false;

/** Правка, ждущая отправки (для повторов и флаша при выходе) */
let pendingPush: { entries: DiaryEntry[]; kcalTarget: number } | null = null;

/* ==================== Запросы ==================== */

interface ServerSnapshot {
  entries: DiaryEntry[];
  kcalTarget: number | null;
}

function parseEntries(v: unknown): DiaryEntry[] {
  if (!Array.isArray(v)) return [];
  const out: DiaryEntry[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.date !== 'string') continue;
    if (o.meal !== 'breakfast' && o.meal !== 'lunch' && o.meal !== 'dinner' && o.meal !== 'snack') continue;
    if (o.kind !== 'eaten' && o.kind !== 'planned') continue;
    if (typeof o.name !== 'string' || !o.name) continue;
    const kcal = Number(o.kcal);
    if (!Number.isFinite(kcal)) continue;
    out.push({
      id: o.id,
      date: o.date,
      meal: o.meal,
      kind: o.kind,
      ...(typeof o.dishId === 'string' ? { dishId: o.dishId } : {}),
      name: o.name,
      kcal,
      ...(Number.isFinite(Number(o.p)) && o.p != null ? { p: Number(o.p) } : {}),
      ...(Number.isFinite(Number(o.f)) && o.f != null ? { f: Number(o.f) } : {}),
      ...(Number.isFinite(Number(o.c)) && o.c != null ? { c: Number(o.c) } : {}),
      ...(Number.isFinite(Number(o.updatedAt)) && o.updatedAt != null
        ? { updatedAt: Number(o.updatedAt) }
        : {}),
    });
  }
  return out;
}

async function fetchSnapshot(): Promise<ServerSnapshot | null> {
  const token = getToken();
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const r = await fetch(`${apiBase()}/api/diary`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    if (r.status !== 200) return null;
    const json = (await r.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json) return null;
    return {
      entries: parseEntries(json.entries),
      kcalTarget: Number.isFinite(Number(json.kcalTarget)) && json.kcalTarget != null
        ? Number(json.kcalTarget)
        : null,
    };
  } catch {
    return null; // сеть/сервер недоступны — тихо работаем локально
  } finally {
    clearTimeout(timer);
  }
}

async function postSnapshot(
  entries: DiaryEntry[],
  kcalTarget: number,
  tokenOverride?: string,
): Promise<boolean> {
  const token = tokenOverride ?? getToken();
  if (!token) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const r = await fetch(`${apiBase()}/api/diary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        entries: entries.map((e) => ({ ...e })),
        kcalTarget,
      }),
      signal: controller.signal,
    });
    return r.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/* ==================== Слияние ==================== */

/**
 * Union по id: сервер дополняет локальное; конфликт одной записи решает
 * метка updatedAt (новее побеждает; у старых записей без метки — локальная).
 */
function mergeEntries(local: DiaryEntry[], server: DiaryEntry[]): DiaryEntry[] {
  const map = new Map<string, DiaryEntry>();
  for (const e of local) map.set(e.id, e);
  for (const s of server) {
    const cur = map.get(s.id);
    if (!cur) map.set(s.id, s);
    else if ((s.updatedAt ?? 0) > (cur.updatedAt ?? 0)) map.set(s.id, s);
  }
  return [...map.values()];
}

/* ==================== Push (локальные изменения → сервер) ==================== */

function scheduleRetry(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    const st = useAppStore.getState();
    if (pendingPush) void pushNow(st.diary, st.kcalTarget);
  }, PUSH_RETRY_MS);
}

async function pushNow(entries: DiaryEntry[], kcalTarget: number): Promise<void> {
  if (applyingServer || !getToken()) return;
  const json = JSON.stringify({ entries, kcalTarget });
  if (json === lastPushedJson) return;
  pendingPush = { entries, kcalTarget };
  const ok = await postSnapshot(entries, kcalTarget);
  if (ok) {
    lastPushedJson = json;
    pendingPush = null;
  } else {
    scheduleRetry();
  }
}

function schedulePush(): void {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const st = useAppStore.getState();
    void pushNow(st.diary, st.kcalTarget);
  }, PUSH_DEBOUNCE_MS);
}

/** Подписка на стор: любые правки дневника/цели уходят на сервер с дебаунсом */
export function initDiarySync(): void {
  useAppStore.subscribe((state, prev) => {
    if (applyingServer) return;
    if (state.diary === prev.diary && state.kcalTarget === prev.kcalTarget) return;
    if (!getToken()) return; // гость: всё остаётся локально
    schedulePush();
  });
}

/* ==================== Pull (аккаунт → локальные данные) ==================== */

/**
 * Вызывается стором аккаунта после успешного входа/инициализации токена.
 * Одно слияние на токен: повторные refresh() со сканом не тянут снапшот заново.
 */
export async function syncOnAuth(): Promise<void> {
  const token = getToken();
  if (!token || token === lastPulledToken) return;
  lastPulledToken = token;

  const snap = await fetchSnapshot();
  if (!snap) {
    lastPulledToken = null; // сервер был недоступен — попробуем при следующем событии
    return;
  }

  const st = useAppStore.getState();
  const freshDevice = st.diary.length === 0 && snap.entries.length > 0;
  const merged = freshDevice ? snap.entries : mergeEntries(st.diary, snap.entries);

  applyingServer = true;
  try {
    if (freshDevice && snap.kcalTarget !== null && snap.kcalTarget >= MIN_TARGET && snap.kcalTarget <= MAX_TARGET) {
      useAppStore.setState({ diary: merged, kcalTarget: snap.kcalTarget });
    } else {
      useAppStore.setState({ diary: merged });
    }
  } finally {
    applyingServer = false;
  }

  // Объединённый снапшот сразу уезжает в аккаунт (гостевые записи сохраняются)
  const after = useAppStore.getState();
  void pushNow(after.diary, after.kcalTarget);
}

/** Выход: сбросить отложенные шаги и успеть отправить правку, сделанную на выходе */
export function onLogout(): void {
  lastPulledToken = null;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const token = getToken();
  const st = useAppStore.getState();
  if (!token || st.diary.length === 0) {
    pendingPush = null;
    return;
  }
  const json = JSON.stringify({ entries: st.diary, kcalTarget: st.kcalTarget });
  if (json === lastPushedJson && !pendingPush) return;
  pendingPush = null;
  // Фоновый флаш с уже захваченным токеном: после очистки токена повторов не будет
  void postSnapshot(st.diary, st.kcalTarget, token);
}
