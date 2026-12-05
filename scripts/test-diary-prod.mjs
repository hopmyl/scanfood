#!/usr/bin/env node
/**
 * E2E-тест синхронизации дневника на ПРОДАКТИВНОМ API (api.scanrecipe.ru).
 * Проверяет: авторизацию, замену снапшота (POST), чтение (GET), обновление
 * цели калорий, валидацию мусора и удаление записей (снапшот без них).
 *
 * Чтобы не жечь лимит регистраций (3/IP/сутки), аккаунт фиксированный:
 * при первом запуске создаётся, дальше — вход. Аккаунт не удаляется.
 *
 *   node scripts/test-diary-prod.mjs
 */

const BASE = process.env.API_BASE || 'https://api.scanrecipe.ru';
const EMAIL = 'diary-sync-test@example.com';
const PASS = 'diary-test-pass-123';

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'ok ' : 'X  '} ${name}${extra ? ` — ${extra}` : ''}`);
}

async function post(path, body, token) {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

async function get(path, token) {
  const r = await fetch(`${BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

let token = null;

try {
  // 0. Без токена — 401
  const anon = await get('/api/diary');
  check('без токена — 401 no_token', anon.status === 401 && anon.json.error === 'no_token');

  // 1. Вход (или регистрация при первом запуске)
  let auth = await post('/api/auth', { action: 'login', email: EMAIL, password: PASS });
  if (auth.status !== 200) {
    auth = await post('/api/auth', { action: 'register', email: EMAIL, password: PASS });
  }
  check('вход/регистрация тестового аккаунта', auth.status === 200, EMAIL);
  token = auth.json.token;
  if (!token) process.exit(1);

  // 2. Пустой дневник нового аккаунта
  const empty = await get('/api/diary', token);
  check('GET: пустой снапшот', empty.status === 200 && Array.isArray(empty.json.entries) && empty.json.entries.length === 0);

  // 3. POST: два планирования + один съеденный + цель калорий
  const t = Date.now();
  const snapshot = {
    kcalTarget: 2100,
    entries: [
      { id: `t1-${t}`, date: '2026-12-05', meal: 'breakfast', kind: 'planned', dishId: 'syrmiki-yagody', name: 'Сырники с ягодами', kcal: 560, p: 32, f: 18, c: 46, updatedAt: t },
      { id: `t2-${t}`, date: '2026-12-05', meal: 'lunch', kind: 'planned', name: 'Свой салат', kcal: 310, updatedAt: t },
      { id: `t3-${t}`, date: '2026-12-04', meal: 'dinner', kind: 'eaten', name: 'Омлет с ветчиной', kcal: 420, p: 28, updatedAt: t - 86400_000 },
    ],
  };
  const push1 = await post('/api/diary', snapshot, token);
  check('POST: снапшот принят', push1.status === 200 && push1.json.ok === true && push1.json.entries === 3);

  // 4. GET: всё на месте
  const pull1 = await get('/api/diary', token);
  const e = pull1.json.entries ?? [];
  check('GET: 3 записи', pull1.status === 200 && e.length === 3);
  const t1 = e.find((x) => x.id === `t1-${t}`);
  check('GET: поля записи roundtrip', !!t1 && t1.name === 'Сырники с ягодами' && t1.dishId === 'syrmiki-yagody' && t1.kcal === 560 && t1.meal === 'breakfast' && t1.kind === 'planned' && t1.updatedAt === t, t1 ? `p=${t1.p}` : 'нет записи');
  check('GET: цель калорий 2100', pull1.json.kcalTarget === 2100);

  // 5. POST: удаление одной записи (снапшот без неё) + смена цели
  const push2 = await post('/api/diary', { kcalTarget: 1900, entries: snapshot.entries.slice(0, 2) }, token);
  const pull2 = await get('/api/diary', token);
  check('POST: замена снапшота удалила запись', push2.status === 200 && (pull2.json.entries ?? []).length === 2);
  check('POST: цель обновилась на 1900', pull2.json.kcalTarget === 1900);

  // 6. Валидация мусора: битая запись отбрасывается, валидные живут
  const push3 = await post('/api/diary', {
    kcalTarget: 2000,
    entries: [
      { id: `ok-${t}`, date: '2026-12-06', meal: 'snack', kind: 'planned', name: 'Орехи', kcal: 180, updatedAt: t },
      { id: 'bad with spaces/!', date: '2026-13-99', meal: 'хлеб', kind: 'hacked', name: '', kcal: -5 },
    ],
  }, token);
  const pull3 = await get('/api/diary', token);
  check('POST: мусор отброшен, валидные приняты', push3.status === 200 && (pull3.json.entries ?? []).length === 1 && pull3.json.entries[0].id === `ok-${t}`);
} catch (e) {
  console.error('Ошибка теста:', e);
  process.exitCode = 1;
} finally {
  console.log(`\nИтог: ${results.filter((r) => r.ok).length}/${results.length} прошло`);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}
