#!/usr/bin/env node
/**
 * db-setup: применяет db/schema.sql к Postgres (Vercel Postgres / Neon).
 * Идемпотентно — можно запускать повторно после каждого релиза.
 *
 * DATABASE_URL берётся из env или scripts/.env (ключ=value; в git не попадает).
 *
 *   node scripts/db-setup.mjs            # применить схему
 *   node scripts/db-setup.mjs --check    # только проверить соединение и таблицы
 *
 * Секреты не печатаем: только host БД (без пароля) и число таблиц.
 */

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import postgres from 'postgres';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_ONLY = process.argv.includes('--check');

// --- получаем DATABASE_URL (env приоритетнее scripts/.env) ---
let url = process.env.DATABASE_URL?.trim() ?? '';
if (!url) {
  const envFile = path.join(root, 'scripts', '.env');
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split('\n')) {
      const m = /^DATABASE_URL\s*=\s*(.+)$/.exec(line.trim());
      if (m) {
        url = m[1].trim().replace(/^["']|["']$/g, '');
        break;
      }
    }
  }
}

if (!url || !/^(postgres|postgresql):\/\//.test(url)) {
  console.error('DATABASE_URL не найден. Укажи его в env или в scripts/.env (DATABASE_URL=postgres://...)');
  console.error('Это адрес Vercel Postgres/Neon: Vercel → проект scanfood-lac → Storage → Postgres → .env.local');
  process.exit(1);
}

const host = new URL(url).host; // печатаем только host, без пользователя/пароля
const sql = postgres(url, { max: 1, connect_timeout: 15 });

try {
  const me = await sql`SELECT current_database() AS db, version() AS v`;
  console.log(`Соединение ок: ${host} / db=${me[0].db}`);

  if (!CHECK_ONLY) {
    const schema = readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8');
    await sql.unsafe(schema);
    console.log('Схема применена (users, scan_usage, admin_log).');
  }

  const tables = await sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' ORDER BY table_name`;
  const names = tables.map((t) => t.table_name);
  console.log('Таблицы:', names.length ? names.join(', ') : '(нет)');

  const need = ['users', 'scan_usage', 'admin_log'];
  const missing = need.filter((t) => !names.includes(t));
  if (missing.length) {
    if (CHECK_ONLY) console.error(`ОТСУТСТВУЮТ таблицы: ${missing.join(', ')} — запусти без --check`);
    else {
      console.error(`Что-то пошло не так: отсутствуют ${missing.join(', ')}`);
      process.exitCode = 1;
    }
  } else {
    const [{ count: users }] = await sql`SELECT count(*) FROM users`;
    const [{ count: usage }] = await sql`SELECT count(*) FROM scan_usage`;
    console.log(`Готово. Пользователей: ${users}, строк учёта сканов: ${usage}.`);
  }
} catch (e) {
  console.error('Ошибка БД:', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await sql.end();
}
