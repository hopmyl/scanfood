#!/usr/bin/env node
/** Отладка персистентности notif_settings на проде */
const BASE = 'https://api.scanrecipe.ru';

async function post(path, body, token) {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
async function get(path, token) {
  const r = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

const email = `lk-dbg-${Date.now().toString(36)}@example.com`;
const reg = await post('/api/auth', { action: 'register', email, password: 'test-pass-123' });
const token = reg.json.token;
console.log('registered:', email, 'uid:', reg.json.user?.id);

const save = await post('/api/account', { action: 'notif', settings: { pantry: false, shopping: true, pro: false } }, token);
console.log('save status:', save.status, 'body:', JSON.stringify(save.json));

const cab = await get('/api/account', token);
console.log('GET notif_settings as returned:', JSON.stringify(cab.json.notif));

// Смена пароля тоже меняет строку users — проверим, что UPDATE в целом работает
const pw = await post('/api/account', { action: 'password-change', currentPassword: 'test-pass-123', newPassword: 'dbg-pass-456' }, token);
console.log('password-change:', pw.status, JSON.stringify(pw.json));
const login = await post('/api/auth', { action: 'login', email, password: 'dbg-pass-456' });
console.log('login with new pass:', login.status);

await post('/api/account', { action: 'delete', password: 'dbg-pass-456' }, token);
console.log('cleanup done');
