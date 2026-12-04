#!/usr/bin/env node
/**
 * E2E-тест личного кабинета на ПРОДАКТИВНОМ API (api.scanrecipe.ru).
 * Проверяет: профиль, уведомления (сохранение), смену пароля (плюс/минус),
 * гейты семьи, удаление аккаунта (152-ФЗ). Аккаунты тестовые, удаляются сами.
 *
 *   node scripts/test-account-prod.mjs
 */

const BASE = process.env.API_BASE || 'https://api.scanrecipe.ru';

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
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
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

async function get(path, token) {
  const r = await fetch(`${BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

const stamp = Date.now().toString(36);
const emailA = `lk-test-a-${stamp}@example.com`;
const emailB = `lk-test-b-${stamp}@example.com`;
const PASS1 = 'test-pass-123';
const PASS2 = 'new-pass-456';

let tokenA = null;
let tokenB = null;

try {
  // 1. Регистрация A (если с этого IP за сутки уже было 3 регистрации —
  // антифарм SIGNUPS_PER_IP_PER_DAY вернёт 429; это фича, не поломка)
  const reg = await post('/api/auth', { action: 'register', email: emailA, password: PASS1 });
  if (reg.status === 429 && (reg.json.error === 'signup_limit' || reg.json.error === 'rate_limited')) {
    console.log('! антифарм: с этого IP за сутки уже создано 3 аккаунта (SIGNUPS_PER_IP_PER_DAY) —');
    console.log('  полный прогон невозможен, это ожидаемая защита. Повторите завтра или с другого IP.');
    process.exit(2);
  }
  check('регистрация A', reg.status === 200 && typeof reg.json.token === 'string', emailA);
  tokenA = reg.json.token;

  // 2. Кабинет: профиль + дефолтные уведомления + семья вне семьи
  const cab1 = await get('/api/account', tokenA);
  check(
    'GET /api/account: профиль',
    cab1.status === 200 &&
      cab1.json.user?.email === emailA &&
      cab1.json.user?.provider === 'email' &&
      typeof cab1.json.user?.createdAt === 'string',
  );
  check(
    'GET /api/account: дефолт уведомлений',
    cab1.json.notif?.pantry === true && cab1.json.notif?.shopping === true && cab1.json.notif?.pro === true,
  );
  check(
    'GET /api/account: вне семьи',
    cab1.json.family?.role === null && Array.isArray(cab1.json.family?.members),
  );
  check('GET /api/account: пробный PRO активен', cab1.json.quota?.plan === 'pro');

  // 3. Уведомления: сохранить и перечитать
  const notif = await post('/api/account', { action: 'notif', settings: { pantry: false, shopping: true, pro: false } }, tokenA);
  check('POST notif: сохранение', notif.status === 200 && notif.json.notif?.pantry === false && notif.json.notif?.pro === false);
  const cab2 = await get('/api/account', tokenA);
  check('GET notif: персистентность', cab2.json.notif?.pantry === false && cab2.json.notif?.shopping === true);

  // 4. Гейты семьи для не-Семья аккаунта
  const inv = await post('/api/account', { action: 'family-invite' }, tokenA);
  check('family-invite без тарифа Семья → 403', inv.status === 403 && inv.json.error === 'family_required');
  const join = await post('/api/account', { action: 'family-join', code: 'no-such-code-xyz' }, tokenA);
  check('family-join с неверным кодом → 400', join.status === 400 && (join.json.error === 'invite_invalid' || join.json.error === 'bad_request'));
  const leave = await post('/api/account', { action: 'family-leave' }, tokenA);
  check('family-leave вне семьи → 404', leave.status === 404 && leave.json.error === 'not_in_family');

  // 5. Смена пароля: неверный текущий
  const badChange = await post('/api/account', { action: 'password-change', currentPassword: 'wrong-pass-999', newPassword: PASS2 }, tokenA);
  check('смена пароля: неверный текущий → 401', badChange.status === 401 && badChange.json.error === 'wrong_password');

  // 6. Смена пароля: верный текущий
  const goodChange = await post('/api/account', { action: 'password-change', currentPassword: PASS1, newPassword: PASS2 }, tokenA);
  check('смена пароля: успех', goodChange.status === 200 && goodChange.json.ok === true);

  // 7. Вход со старым и новым паролем
  const oldLogin = await post('/api/auth', { action: 'login', email: emailA, password: PASS1 });
  check('вход со старым паролем → 401', oldLogin.status === 401 && oldLogin.json.error === 'bad_credentials');
  const newLogin = await post('/api/auth', { action: 'login', email: emailA, password: PASS2 });
  check('вход с новым паролем → 200', newLogin.status === 200 && typeof newLogin.json.token === 'string');
  tokenA = newLogin.json.token;

  // 8. Слабый новый пароль отклоняется
  const weakChange = await post('/api/account', { action: 'password-change', currentPassword: PASS2, newPassword: '12345678' }, tokenA);
  check('слабый пароль → 400', weakChange.status === 400 && weakChange.json.error === 'bad_request');

  // 9. Регистрация B (для проверки того, что удаление A не задело других).
  // Может упереться в тот же антифарм-лимит — тогда честно пропускаем.
  const regB = await post('/api/auth', { action: 'register', email: emailB, password: PASS1 });
  if (regB.status === 200) {
    check('регистрация B', true);
    tokenB = regB.json.token;

    // 10. Удаление аккаунта A: неверный пароль → отказ, верный → удаление
    const badDelete = await post('/api/account', { action: 'delete', password: 'wrong-pass-999' }, tokenA);
    check('удаление: неверный пароль → 401', badDelete.status === 401 && badDelete.json.error === 'wrong_password');
    const del = await post('/api/account', { action: 'delete', password: PASS2 }, tokenA);
    check('удаление аккаунта → ok', del.status === 200 && del.json.deleted === true);

    // 11. После удаления: профиль A недоступен, токен мёртв
    const meAfter = await get('/api/auth', tokenA);
    check('после удаления: токен недействителен', meAfter.status === 401 && meAfter.json.error === 'user_not_found');
    const cabAfter = await get('/api/account', tokenA);
    check('после удаления: кабинет недоступен', cabAfter.status === 401);

    // 12. B остаётся жив и без семьи (CASCADE не задел чужие данные)
    const cabB = await get('/api/account', tokenB);
    check('аккаунт B не пострадал', cabB.status === 200 && cabB.json.family?.role === null);
    // Прибрать за собой тестовый B
    await post('/api/account', { action: 'delete', password: PASS1 }, tokenB);
    console.log('(тестовый аккаунт B удалён)');
  } else {
    check(
      'регистрация B (антифарм)',
      regB.status === 429 && regB.json.error === 'signup_limit',
      `пропущено — защита регистраций сработала (${regB.status})`,
    );
    // Удаляем A напрямую (проверка CASCADE с B невозможна)
    const del = await post('/api/account', { action: 'delete', password: PASS2 }, tokenA);
    check('удаление аккаунта → ok', del.status === 200 && del.json.deleted === true);
    const cabAfter = await get('/api/account', tokenA);
    check('после удаления: кабинет недоступен', cabAfter.status === 401);
  }
} catch (e) {
  check('тест не упал с исключением', false, String(e));
}

const failed = results.filter((r) => !r.ok);
console.log(`\nИтог: ${results.length - failed.length}/${results.length} проверок пройдено`);
process.exit(failed.length ? 1 : 0);
