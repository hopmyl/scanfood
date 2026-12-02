#!/usr/bin/env node
/**
 * Тесты этапа 2 «OAuth» — чистая логика server/oauth-core.ts (+ миграции
 * SCHEMA_SQL из server/auth-core.ts). Node 22.6+ стрипает TS-типы нативно.
 *
 *   node scripts/test-oauth.mjs
 *
 * Сеть и БД не нужны: подписи state, разбор профиля, сборка URL — детерминировано.
 */

import assert from 'node:assert/strict';
import {
  OAUTH_STATE_TTL_MS,
  HANDSHAKE_TTL_MINUTES,
  OAUTH_FINISH_PATH,
  signOAuthState,
  verifyOAuthState,
  buildAuthorizeUrl,
  newHandshakeCode,
  parseYandexProfile,
  finishRedirect,
} from '../server/oauth-core.ts';
import { SCHEMA_SQL } from '../server/auth-core.ts';

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
}

const SECRET = 'x'.repeat(40); // тот же минимум длины, что и SESSION_SECRET на сервере

/* ---------- state: подпись и проверка ---------- */

ok('state:roundtrip — своя подпись свежая', () => {
  const state = signOAuthState(SECRET);
  assert.match(state, /^[\w-]+\.[\w-]+\.[\w-]+$/, 'формат ts.rand.sig');
  assert.equal(verifyOAuthState(state, SECRET), true);
});

ok('state:чужой секрет не проходит', () => {
  assert.equal(verifyOAuthState(signOAuthState(SECRET), 'y'.repeat(40)), false);
});

ok('state:подделка rand/подписи не проходит', () => {
  const [ts, rand, sig] = signOAuthState(SECRET).split('.');
  assert.equal(verifyOAuthState(`${ts}.злойrand.${sig}`, SECRET), false);
  assert.equal(verifyOAuthState(`${ts}.${rand}.${sig.slice(0, -2)}`, SECRET), false);
  assert.equal(verifyOAuthState(`${ts}.${rand}.${'A'.repeat(sig.length)}`, SECRET), false);
});

ok('state:протух через TTL+1с, валиден на границе', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const state = signOAuthState(SECRET, now);
  assert.equal(verifyOAuthState(state, SECRET, new Date(now.getTime() + OAUTH_STATE_TTL_MS)), true);
  assert.equal(
    verifyOAuthState(state, SECRET, new Date(now.getTime() + OAUTH_STATE_TTL_MS + 1000)),
    false,
  );
});

ok('state:часовой запас на сдвиг часов назад, дальше — нет', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const state = signOAuthState(SECRET, now);
  assert.equal(verifyOAuthState(state, SECRET, new Date(now.getTime() - 30 * 60_000)), true);
  assert.equal(verifyOAuthState(state, SECRET, new Date(now.getTime() - 2 * 3600_000)), false);
});

ok('state:мусор не проходит (не строка, не 3 части, пустые части)', () => {
  assert.equal(verifyOAuthState(null, SECRET), false);
  assert.equal(verifyOAuthState(123, SECRET), false);
  assert.equal(verifyOAuthState('a.b', SECRET), false);
  assert.equal(verifyOAuthState('a.b.c.d', SECRET), false);
  assert.equal(verifyOAuthState('.rand.sig', SECRET), false);
  assert.equal(verifyOAuthState('not-a-state', SECRET), false);
});

/* ---------- authorize URL ---------- */

ok('authorize URL: параметры и кодирование redirect_uri', () => {
  const url = buildAuthorizeUrl('client123', 'https://api.scanrecipe.ru/api/auth-yandex-callback', 'st.ate1');
  assert.ok(url.startsWith('https://oauth.yandex.ru/authorize?'));
  const u = new URL(url);
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('client_id'), 'client123');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.scanrecipe.ru/api/auth-yandex-callback');
  assert.equal(u.searchParams.get('state'), 'st.ate1');
});

/* ---------- handshake code ---------- */

ok('handshake: 256 бит, уникален', () => {
  const a = newHandshakeCode();
  const b = newHandshakeCode();
  assert.ok(a.length >= 40, `длина base64url от 32 байт: ${a.length}`);
  assert.notEqual(a, b);
  assert.match(a, /^[\w-]+$/, 'только символы base64url');
});

/* ---------- parseYandexProfile ---------- */

ok('профиль: default_email приоритетен', () => {
  const p = parseYandexProfile({
    login: 'ivan',
    default_email: 'Ivan@Ya.ru',
    emails: ['old@mail.ru'],
    display_name: 'Иван',
  });
  assert.deepEqual(p, { login: 'ivan', email: 'ivan@ya.ru', displayName: 'Иван' });
});

ok('профиль: email из массива, login-фолбэк на id', () => {
  const p = parseYandexProfile({ id: '123456', emails: ['user@yandex.ru'] });
  assert.equal(p?.email, 'user@yandex.ru');
  assert.equal(p?.login, '123456');
  assert.equal(p?.displayName, null);
});

ok('профиль: без email — null (вход невозможен)', () => {
  assert.equal(parseYandexProfile({ login: 'ivan' }), null);
  assert.equal(parseYandexProfile({ login: 'ivan', emails: ['не-мейл'] }), null);
});

ok('профиль: без login/id — null; мусор — null', () => {
  assert.equal(parseYandexProfile({ default_email: 'a@b.ru' }), null);
  assert.equal(parseYandexProfile(null), null);
  assert.equal(parseYandexProfile('строка'), null);
  assert.equal(parseYandexProfile(42), null);
});

/* ---------- finishRedirect ---------- */

ok('finish URL: code, error, слэши в SITE_URL', () => {
  assert.equal(finishRedirect('https://scanrecipe.ru', { code: 'abc' }), `${'https://scanrecipe.ru'}${OAUTH_FINISH_PATH}?code=abc`);
  assert.equal(finishRedirect('https://scanrecipe.ru/', { error: 'no_email' }), `https://scanrecipe.ru${OAUTH_FINISH_PATH}?error=no_email`);
  assert.equal(finishRedirect('https://scanrecipe.ru', {}), `https://scanrecipe.ru${OAUTH_FINISH_PATH}`);
});

/* ---------- миграции схемы ---------- */

ok('SCHEMA_SQL: oauth_handshake и users.provider присутствуют', () => {
  assert.match(SCHEMA_SQL, /CREATE TABLE IF NOT EXISTS oauth_handshake/);
  assert.match(SCHEMA_SQL, /ALTER TABLE users ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'email'/);
  assert.match(SCHEMA_SQL, /expires_at timestamptz NOT NULL DEFAULT now\(\) \+ interval '5 minutes'/);
});

ok('константы: state 10 минут, код 5 минут', () => {
  assert.equal(OAUTH_STATE_TTL_MS, 10 * 60_000);
  assert.equal(HANDSHAKE_TTL_MINUTES, 5);
});

console.log(`\n${passed} проверок пройдено.`);
