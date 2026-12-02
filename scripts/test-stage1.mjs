#!/usr/bin/env node
/**
 * Тесты этапа 1 «Аккаунты + квоты» — чистая логика из server/auth-core.ts
 * (Node 22.6+ стрипает TS-типы нативно; на Node 24 — по умолчанию).
 *
 *   node scripts/test-stage1.mjs
 *
 * БД и сеть не нужны: токены, хеши, окна, тарифы — детерминированная математика.
 */

import assert from 'node:assert/strict';
import {
  PLAN_SCANS_PER_WEEK,
  SCHEMA_SQL,
  TRIAL_DAYS,
  TRIAL_PLAN,
  effectivePlan,
  effectiveQuota,
  hashPassword,
  mskWeekStart,
  nextWeekResetIso,
  normalizeEmail,
  normalizePlan,
  quotaInfo,
  signToken,
  trialActive,
  trialEndsIso,
  validatePassword,
  verifyPassword,
  verifyToken,
  bearerFromHeader,
  ANON_SCANS_PER_WEEK,
  SIGNUPS_PER_IP_PER_DAY,
  SCAN_BURST,
  AUTH_BURST,
  ADMIN_BURST,
  clientIp,
  hashIp,
  rateLimited,
  LOGIN_MAX_FAILED,
  LOGIN_LOCK_MINUTES,
} from '../server/auth-core.ts';

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
}

/* ---------- Пароли ---------- */

ok('hashPassword: соли уникальны, verify проходит', () => {
  const a = hashPassword('пароль123');
  const b = hashPassword('пароль123');
  assert.notEqual(a.salt, b.salt, 'соль должна быть случайной');
  assert.ok(verifyPassword('пароль123', a.salt, a.hash));
  assert.ok(verifyPassword('пароль123', b.salt, b.hash));
});

ok('verifyPassword: неверный пароль не проходит', () => {
  const { salt, hash } = hashPassword('пароль123');
  assert.equal(verifyPassword('пароль124', salt, hash), false);
  assert.equal(verifyPassword('', salt, hash), false);
  assert.equal(verifyPassword('пароль123', 'битая-соль', hash), false);
});

ok('validatePassword: правила 8+ символов, буква+цифра', () => {
  assert.equal(validatePassword('abc12345'), 'abc12345');
  assert.equal(validatePassword('я1буква9'), 'я1буква9');
  assert.equal(validatePassword('кот1'), null); // < 8
  assert.equal(validatePassword('7букв+1'), null); // ровно 7 символов
  assert.equal(validatePassword('толькобуквыбуквы'), null); // нет цифр
  assert.equal(validatePassword('12345678'), null); // нет букв
  assert.equal(validatePassword(null), null);
  assert.equal(validatePassword(12345678), null);
});

ok('normalizeEmail: нижний регистр и отсечение пробелов', () => {
  assert.equal(normalizeEmail('  Ivan@Mail.RU '), 'ivan@mail.ru');
  assert.equal(normalizeEmail('без-собаки'), null);
  assert.equal(normalizeEmail('a@b'), null); // нет доменной точки
  assert.equal(normalizeEmail(''), null);
});

/* ---------- Токены ---------- */

const SECRET = 'x'.repeat(48);

ok('sign/verify: круговой обмен и чужой секрет', () => {
  const t = signToken('11111111-2222-3333-4444-555555555555', SECRET);
  assert.equal(verifyToken(t, SECRET), '11111111-2222-3333-4444-555555555555');
  assert.equal(verifyToken(t, 'y'.repeat(48)), null, 'другой секрет — токен не валиден');
});

ok('verifyToken: подделка подписи и payload', () => {
  const t = signToken('11111111-2222-3333-4444-555555555555', SECRET);
  const tamperedSig = t.slice(0, -4) + 'AAAA';
  assert.equal(verifyToken(tamperedSig, SECRET), null);
  const [payload, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ uid: '99999999-9999-9999-9999-999999999999', exp: Math.floor(Date.now() / 1000) + 999 }))
    .toString('base64url');
  assert.equal(verifyToken(`${forged}.${sig}`, SECRET), null, 'чужой payload с чужой подписью');
});

ok('verifyToken: истёкший токен', () => {
  const past = new Date(Date.now() - 31 * 86400_000);
  const t = signToken('11111111-2222-3333-4444-555555555555', SECRET, past);
  assert.equal(verifyToken(t, SECRET), null);
});

ok('verifyToken: мусорные входы не роняют', () => {
  for (const bad of ['', '.', 'a.', '.a', 'a.b.c', '!!!.???', Buffer.from([0, 159]).toString('latin1')]) {
    assert.equal(verifyToken(bad, SECRET), null, `токен ${JSON.stringify(bad)} должен быть отклонён`);
  }
});

ok('bearerFromHeader: вытаскивает токен', () => {
  assert.equal(bearerFromHeader('Bearer abc.def'), 'abc.def');
  assert.equal(bearerFromHeader('bearer  abc.def '), 'abc.def');
  assert.equal(bearerFromHeader('Basic xyz'), null);
  assert.equal(bearerFromHeader(undefined), null);
});

/* ---------- Недельные окна (Пн 00:00 МСК) ---------- */

ok('mskWeekStart: известные даты', () => {
  // 2026-11-30 — понедельник. Среда 2026-12-02 15:40 МСК → неделя от 2026-11-30
  assert.equal(mskWeekStart(new Date('2026-12-02T12:40:00Z')), '2026-11-30');
  // Понедельник 00:30 МСК (2026-11-30) → та же неделя
  assert.equal(mskWeekStart(new Date('2026-11-29T21:30:00Z')), '2026-11-30');
  // Воскресенье 23:59 МСК (2026-11-29 20:59 UTC) → НЕДеля от 2026-11-23
  assert.equal(mskWeekStart(new Date('2026-11-29T20:59:00Z')), '2026-11-23');
  // Ровно граница: Вс 20:00:00Z = Пн 00:00 МСК? Нет — Пн 00:00 МСК = Вс 21:00Z
  assert.equal(mskWeekStart(new Date('2026-12-06T21:00:00Z')), '2026-12-07');
});

ok('nextWeekResetIso: сдвиг на следующий понедельник МСК', () => {
  const iso = nextWeekResetIso(new Date('2026-12-02T12:40:00Z'));
  // Пн 00:00 МСК = Вс 21:00 UTC: мгновение сброса квоты
  assert.equal(new Date(iso).toISOString(), '2026-12-06T21:00:00.000Z');
});

/* ---------- Тарифы и квоты ---------- */

ok('норма тарифов и лимиты по плану', () => {
  assert.deepEqual(PLAN_SCANS_PER_WEEK, { lite: 1, pro: 5, family: 25 });
  assert.equal(normalizePlan('pro'), 'pro');
  assert.equal(normalizePlan('family'), 'family');
  assert.equal(normalizePlan('lite'), 'lite');
  assert.equal(normalizePlan(undefined), 'lite');
  assert.equal(normalizePlan('hackerman'), 'lite');
});

ok('effectiveQuota: оверрайд админа побеждает тариф', () => {
  assert.equal(effectiveQuota('lite', null), 1);
  assert.equal(effectiveQuota('pro', null), 5);
  assert.equal(effectiveQuota('family', null), 25);
  assert.equal(effectiveQuota('lite', 10), 10);
  assert.equal(effectiveQuota('pro', 0), 0); // админ может заморозить
  assert.equal(effectiveQuota('pro', -5), 5); // отрицательный — игнор
  assert.equal(effectiveQuota('pro', 2.9), 2); // округляем вниз
});

ok('quotaInfo: остаток и дата сброса (без пробного)', () => {
  const q = quotaInfo('pro', null, 3, null, new Date('2026-12-02T12:40:00Z'));
  assert.equal(q.limit, 5);
  assert.equal(q.used, 3);
  assert.equal(q.left, 2);
  assert.equal(q.planLabel, 'PRO');
  assert.equal(new Date(q.resetsAt).toISOString(), '2026-12-06T21:00:00.000Z');
  assert.equal(q.trial, null, 'без trial_ends_at поле trial — null');
  assert.equal(q.basePlan, 'pro');
  const zero = quotaInfo('lite', null, 5, null, new Date('2026-12-02T12:40:00Z'));
  assert.equal(zero.left, 0);
});

/* ---------- Пробный ПРО (7 дней при регистрации) ---------- */

ok('константы пробного: PRO на 7 дней', () => {
  assert.equal(TRIAL_PLAN, 'pro');
  assert.equal(TRIAL_DAYS, 7);
});

ok('trialEndsIso: ровно +7 дней', () => {
  const now = new Date('2026-12-02T12:40:00Z');
  assert.equal(trialEndsIso(now), '2026-12-09T12:40:00.000Z');
});

ok('trialActive: активен до конца, в мгновение окончания — уже нет', () => {
  const end = trialEndsIso(new Date('2026-12-02T00:00:00Z'));
  assert.equal(trialActive(end, new Date('2026-12-05T00:00:00Z')), true);
  assert.equal(trialActive(end, new Date('2026-12-09T00:00:00Z')), false, 'ровно в момент окончания — не активен');
  assert.equal(trialActive(end, new Date('2026-12-20T00:00:00Z')), false);
});

ok('trialActive: пустые и битые значения — не активен', () => {
  const now = new Date('2026-12-05T00:00:00Z');
  for (const bad of [null, undefined, '', 'мусор', '2026-13-45']) {
    assert.equal(trialActive(bad, now), false, String(bad));
  }
});

ok('effectivePlan: пробный поднимает Лайт до PRO, платные не трогает', () => {
  const end = trialEndsIso(new Date('2026-12-02T00:00:00Z'));
  const now = new Date('2026-12-03T00:00:00Z');
  assert.equal(effectivePlan('lite', end, now), 'pro');
  assert.equal(effectivePlan('lite', null, now), 'lite');
  assert.equal(effectivePlan('lite', end, new Date('2026-12-20T00:00:00Z')), 'lite', 'пробный истёк → Лайт');
  assert.equal(effectivePlan('pro', end, now), 'pro');
  assert.equal(effectivePlan('family', end, now), 'family');
});

ok('quotaInfo: в пробный период лимиты PRO и поле trial заполнено', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  const end = trialEndsIso(new Date('2026-12-02T10:00:00Z'));
  const q = quotaInfo('lite', null, 2, end, now);
  assert.equal(q.plan, 'pro');
  assert.equal(q.basePlan, 'lite');
  assert.equal(q.planLabel, 'PRO');
  assert.equal(q.limit, 5, 'в пробный период лимит как у PRO');
  assert.equal(q.left, 3);
  assert.equal(q.trial?.active, true);
  assert.equal(q.trial?.endsAt, end);
  assert.equal(q.trial?.daysLeft, 6);
});

ok('quotaInfo: после окончания пробного — Лайт, trial остаётся для показа', () => {
  const end = trialEndsIso(new Date('2026-12-02T10:00:00Z'));
  const q = quotaInfo('lite', null, 0, end, new Date('2026-12-15T10:00:00Z'));
  assert.equal(q.plan, 'lite');
  assert.equal(q.limit, 1);
  assert.ok(q.trial !== null, 'поле trial остаётся — UI показывает «пробный закончился»');
  assert.equal(q.trial?.active, false);
});

ok('quotaInfo: оверрайд админа сильнее пробного тарифа', () => {
  const end = trialEndsIso(new Date('2026-12-02T10:00:00Z'));
  const q = quotaInfo('lite', 10, 0, end, new Date('2026-12-03T10:00:00Z'));
  assert.equal(q.plan, 'pro');
  assert.equal(q.limit, 10, 'персональный оверрайд побеждает');
});

/* ---------- Схема ---------- */

ok('SCHEMA_SQL содержит все три таблицы и колонку пробного', () => {
  for (const t of ['users', 'scan_usage', 'admin_log']) {
    assert.ok(SCHEMA_SQL.includes(`CREATE TABLE IF NOT EXISTS ${t}`), t);
  }
  assert.ok(SCHEMA_SQL.includes("CHECK (plan IN ('lite', 'pro', 'family'))"));
  assert.ok(SCHEMA_SQL.includes('trial_ends_at timestamptz'), 'колонка trial_ends_at');
  assert.ok(SCHEMA_SQL.includes('ADD COLUMN IF NOT EXISTS trial_ends_at'), 'идемпотентная миграция');
});

/* ---------- Этап 1.2: защита (гость, всплески, фарм пробных) ---------- */

ok('константы защиты: гость 1 скан/нед (решение 2026-12-02), 3 регистрации/IP/сутки, окна всплесков', () => {
  assert.equal(ANON_SCANS_PER_WEEK, 1);
  assert.equal(SIGNUPS_PER_IP_PER_DAY, 3);
  assert.equal(SCAN_BURST.max, 8);
  assert.equal(SCAN_BURST.windowMs, 5 * 60_000);
  assert.equal(AUTH_BURST.max, 10);
  assert.equal(ADMIN_BURST.max, 5);
});

ok('clientIp: первый hop x-forwarded-for, x-real-ip как запасной', () => {
  assert.equal(clientIp({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), '203.0.113.7');
  assert.equal(clientIp({ 'x-forwarded-for': ['198.51.100.2', '10.0.0.2'] }), '198.51.100.2');
  assert.equal(clientIp({ 'x-real-ip': '192.0.2.9' }), '192.0.2.9');
  assert.equal(clientIp({}), 'unknown');
});

ok('hashIp: стабилен, зависит от секрета, сырой IP не восстанавливается', () => {
  const a = hashIp('203.0.113.7', 'secret-secret-secret-secret');
  const b = hashIp('203.0.113.7', 'secret-secret-secret-secret');
  const c = hashIp('203.0.113.8', 'secret-secret-secret-secret');
  const d = hashIp('203.0.113.7', 'другой-секрет-длинный-достаточно');
  assert.equal(a, b, 'одинаковый вход → одинаковый хеш');
  assert.notEqual(a, c, 'другой IP → другой хеш');
  assert.notEqual(a, d, 'другой секрет → другой хеш');
  assert.equal(a.length, 32, 'hex 32 символа');
  assert.ok(!a.includes('203'), 'в хеше нет куска IP');
});

ok('rateLimited: пропускает до max, блокирует дальше, окно скользящее', () => {
  const key = 'test:alpha';
  const t0 = 1_000_000;
  for (let i = 0; i < 3; i++) {
    assert.equal(rateLimited(key, 3, 60_000, t0 + i), false, `попытка ${i + 1} проходит`);
  }
  assert.equal(rateLimited(key, 3, 60_000, t0 + 5_000), true, '4-я попытка блокируется');
  assert.equal(rateLimited(key, 3, 60_000, t0 + 10_000), true, '5-я тоже');
  // окно скользящее: первая попытка старше 60 с — место освобождается
  assert.equal(rateLimited(key, 3, 60_000, t0 + 60_001), false, 'через окно снова проходит');
});

ok('rateLimited: ключи изолированы', () => {
  assert.equal(rateLimited('test:beta', 1, 60_000, 5_000_000), false);
  assert.equal(rateLimited('test:gamma', 1, 60_000, 5_000_000), false, 'другой ключ не задет');
  assert.equal(rateLimited('test:beta', 1, 60_000, 5_000_001), true);
});

ok('SCHEMA_SQL содержит anon_usage и signup_log (этап 1.2)', () => {
  assert.ok(SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS anon_usage'));
  assert.ok(SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS signup_log'));
  assert.ok(SCHEMA_SQL.includes('PRIMARY KEY (ip_hash, week_start)'));
  assert.ok(SCHEMA_SQL.includes('signup_log_ip_time_idx'));
});

ok('блокировка входа: константы и колонки схемы на месте (брутфорс)', () => {
  assert.equal(LOGIN_MAX_FAILED, 8);
  assert.equal(LOGIN_LOCK_MINUTES, 15);
  assert.ok(SCHEMA_SQL.includes('failed_count integer NOT NULL DEFAULT 0'));
  assert.ok(SCHEMA_SQL.includes('failed_until timestamptz'));
  assert.ok(SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS admin_guard'));
});

console.log(`\nПрошло тестов: ${passed}`);

