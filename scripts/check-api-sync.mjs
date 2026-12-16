#!/usr/bin/env node
/**
 * check-api-sync: каноники server/auth-core.ts и server/oauth-core.ts
 * продублированы в api/*.ts между маркерами //<SYNC:…> … //</SYNC:…>
 * (см. урок FUNCTION_INVOCATION_FAILED в DEPLOY.md — api-функции
 * самодостаточные).
 *
 * Нормализация при сравнении:
 *   - отбрасываются строки import … (в api-файлах блок содержит свой импорт crypto);
 *   - отбрасывается префикс "export " (в канонике экспортируем для тестов);
 *   - пустые строки и концевые пробелы не учитываются.
 *
 *   node scripts/check-api-sync.mjs          # сверка всех групп
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const GROUPS = [
  {
    marker: 'auth-core',
    canonical: 'server/auth-core.ts',
    files: [
      'api/auth.ts',
      'api/scan.ts',
      'api/admin.ts',
      'api/auth-yandex.ts',
      'api/auth-exchange.ts',
      'api/account.ts',
      'api/diary.ts',
      'api/pay.ts',
      'api/pay-webhook.ts',
    ],
  },
  {
    marker: 'robokassa-core',
    canonical: 'server/robokassa-core.ts',
    files: [
      'api/pay.ts',
      'api/pay-webhook.ts',
    ],
  },
  {
    marker: 'oauth-core',
    canonical: 'server/oauth-core.ts',
    files: [
      'api/auth-yandex.ts',
      'api/auth-exchange.ts',
    ],
  },
];

function extractBlock(file, marker) {
  const src = readFileSync(path.join(root, file), 'utf8');
  // Анкорим маркеры на начало строки: в докстрингах каноников есть ТЕКСТОВЫЕ
  // упоминания "//<SYNC:auth-core> …", indexOf нашёл бы их по ошибке.
  const start = src.search(new RegExp(`^//<SYNC:${marker}>$`, 'm'));
  const end = src.search(new RegExp(`^//</SYNC:${marker}>$`, 'm'));
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`SYNC-маркеры ${marker} не найдены`);
  }
  return src
    .slice(src.indexOf('\n', start), end) // содержимое после строки-маркера
    .split('\n')
    .filter((l) => !/^\s*import\s/.test(l))
    // Баннеры-секции (/* ==== … ==== */) — оформление каноника, не логика:
    // в api-файлах свои баннеры вне блока, при сверке игнорируем
    .filter((l) => !/^\/\* ={4,}.*={4,} \*\/$/.test(l.trim()))
    .map((l) => l.replace(/^export\s+/, '').replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0)
    .join('\n');
}

let failed = false;
for (const group of GROUPS) {
  let canonical = null;
  for (const file of [group.canonical, ...group.files]) {
    let block;
    try {
      block = extractBlock(file, group.marker);
    } catch (e) {
      console.error(`X ${file} [${group.marker}]: ${e.message}`);
      failed = true;
      continue;
    }
    if (canonical === null) {
      canonical = block;
      console.log(`= ${file} [${group.marker}]: каноник, ${block.split('\n').length} строк`);
      continue;
    }
    if (block === canonical) {
      console.log(`= ${file} [${group.marker}]: синхронно с каноником`);
    } else {
      failed = true;
      // Первый расходящийся блок — показать место расхождения
      const a = canonical.split('\n');
      const b = block.split('\n');
      let i = 0;
      while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
      console.error(
        `X ${file} [${group.marker}]: РАСХОЖДЕНИЕ с каноником (первое на строке ${i + 1} блока):`,
      );
      console.error(`    каноник: ${JSON.stringify(a[i] ?? '(конец)')}`);
      console.error(`    файл:    ${JSON.stringify(b[i] ?? '(конец)')}`);
    }
  }
}

if (failed) {
  console.error('\nСИНХРОНИЗАЦИЯ СЛОМАНА — запусти node scripts/apply-sync.mjs.');
  process.exit(1);
}
console.log('\nOK: все SYNC-блоки соответствуют каноникам.');
