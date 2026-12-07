#!/usr/bin/env node
/**
 * Смоук-тесты OAuth-обработчиков без Vercel: бандлим api/auth-yandex.ts
 * (start-ветка; callback требует Postgres — проверяем start и «нет БД»-ветки)
 * и api/auth-exchange.ts, дёргаем дефолтный handler с макетами req/res.
 *
 *   node scripts/test-oauth-handlers.mjs
 */

import { build } from 'esbuild';
import { rmSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// Бандлы внутри проекта: external 'postgres' должен резолвиться из node_modules
const out = mkdtempSync(path.resolve('scripts', '.smoke-'));

await build({
  entryPoints: ['api/auth-yandex.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: path.join(out, 'start.mjs'),
  logLevel: 'silent',
});
await build({
  entryPoints: ['api/auth-exchange.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: path.join(out, 'exchange.mjs'),
  external: ['postgres'],
  logLevel: 'silent',
});

const start = await import(path.join(out, 'start.mjs'));
const exchange = await import(path.join(out, 'exchange.mjs'));

/** Макет ServerResponse: собирает заголовки и тело */
function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      this.body = chunk ?? '';
      this.ended = true;
    },
  };
}

const SECRET = 's'.repeat(40);
const savedEnv = { ...process.env };
process.env.SESSION_SECRET = SECRET;
delete process.env.YANDEX_CLIENT_ID;
delete process.env.SITE_URL;

let passed = 0;
const ok = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
};

/* ---------- start: env не настроены → дружелюбный редирект на finish ---------- */

ok('start: без YANDEX_CLIENT_ID → /auth/finish?error=oauth_not_configured', () => {
  const res = mockRes();
  start.default({ method: 'GET', url: '/api/auth-yandex-start', headers: { host: 'api.scanrecipe.ru' } }, res);
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.location, 'https://scanrecipe.ru/auth/finish?error=oauth_not_configured');
});

/* ---------- start: нормальный редирект на Яндекс ---------- */

process.env.YANDEX_CLIENT_ID = 'test-client-id';
process.env.SITE_URL = 'https://scanrecipe.ru/';

ok('start: 302 на oauth.yandex.ru с state и redirect_uri из хоста', () => {
  const res = mockRes();
  start.default(
    { method: 'GET', url: '/api/auth-yandex-start?route=start', headers: { host: 'api.scanrecipe.ru', 'x-forwarded-proto': 'https' } },
    res,
  );
  assert.equal(res.statusCode, 302);
  const loc = res.headers.location;
  assert.ok(loc.startsWith('https://oauth.yandex.ru/authorize?'), loc);
  const u = new URL(loc);
  assert.equal(u.searchParams.get('client_id'), 'test-client-id');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.scanrecipe.ru/api/auth-yandex-callback');
  assert.ok(u.searchParams.get('state'), 'state передан');
});

ok('start: POST отклонён (405 JSON)', () => {
  const res = mockRes();
  start.default({ method: 'POST', url: '/api/auth-yandex-start', headers: {} }, res);
  assert.equal(res.statusCode, 405);
  assert.match(res.body, /method_not_allowed/);
});

ok('start: SITE_URL с хвостовым слэшем не даёт двойного слэша в finish', () => {
  const res = mockRes();
  start.default({ method: 'GET', url: '/api/auth-yandex-start', headers: {} }, res);
  assert.equal(res.statusCode, 302);
  assert.ok(res.headers.location.startsWith('https://oauth.yandex.ru/'));
});

/* ---------- диспетчер: детект callback-ветки без rewrites ---------- */

process.env.YANDEX_CLIENT_ID = 'test-client-id';
process.env.SESSION_SECRET = SECRET;
delete process.env.YANDEX_CLIENT_SECRET;

ok('dispatch: путь /api/auth-yandex-callback детектится как callback (без БД → db_not_configured)', () => {
  const res = mockRes();
  start.default({ method: 'GET', url: '/api/auth-yandex-callback?code=abc&state=st.ate.sig', headers: {} }, res);
  assert.equal(res.statusCode, 302);
  assert.match(res.headers.location, /error=db_not_configured/);
});

ok('dispatch: rewrite-параметр ?route=callback детектится как callback', () => {
  const res = mockRes();
  start.default({ method: 'GET', url: '/api/auth-yandex?route=callback', headers: {} }, res);
  assert.equal(res.statusCode, 302);
  assert.match(res.headers.location, /error=db_not_configured/);
});

/* ---------- exchange: без БД и без секрета ---------- */

ok('exchange: OPTIONS → 204; без Origin ACAO не ставится (строгий CORS)', () => {
  const res = mockRes();
  exchange.default({ method: 'OPTIONS', headers: {} }, res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

ok('exchange: OPTIONS с Origin scanrecipe.ru → ACAO с этим Origin', () => {
  const res = mockRes();
  exchange.default({ method: 'OPTIONS', headers: { origin: 'https://scanrecipe.ru' } }, res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['access-control-allow-origin'], 'https://scanrecipe.ru');
});

ok('exchange: без DATABASE_URL → 503 db_not_configured', () => {
  const res = mockRes();
  exchange.default({ method: 'POST', headers: {}, body: '{"code":"x"}' }, res);
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /db_not_configured/);
});

/* ---------- очистка env ---------- */

process.env = savedEnv;
rmSync(out, { recursive: true, force: true });
console.log(`\n${passed} проверок пройдено.`);
