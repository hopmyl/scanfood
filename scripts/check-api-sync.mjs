#!/usr/bin/env node
/**
 * check-api-sync: каноник server/auth-core.ts продублирован в api/*.ts
 * между маркерами //<SYNC:auth-core> … //</SYNC:auth-core> (см. урок
 * FUNCTION_INVOCATION_FAILED в DEPLOY.md — api-функции самодостаточные).
 *
 * Нормализация при сравнении:
 *   - отбрасываются строки import … (в api-файлах блок содержит свой импорт crypto);
 *   - отбрасывается префикс "export " (в канонике экспортируем для тестов);
 *   - пустые строки и концевые пробелы не учитываются.
 *
 *   node scripts/check-api-sync.mjs          # сверка всех файлов
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = [
  'server/auth-core.ts', // каноник — первый
  'api/auth.ts',
  'api/scan.ts',
  'api/admin.ts',
];

const BEGIN = '//<SYNC:auth-core>';
const END = '//</SYNC:auth-core>';

function extractBlock(file) {
  const src = readFileSync(path.join(root, file), 'utf8');
  // Анкорим маркеры на начало строки: в докстринге каноника есть ТЕКСТОВЫЕ
  // упоминания "//<SYNC:auth-core> …", indexOf нашёл бы их по ошибке.
  const start = src.search(/^\/\/<SYNC:auth-core>$/m);
  const end = src.search(/^\/\/<\/SYNC:auth-core>$/m);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`${file}: SYNC-маркеры не найдены`);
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
let canonical = null;
for (const file of FILES) {
  let block;
  try {
    block = extractBlock(file);
  } catch (e) {
    console.error(`X ${file}: ${e.message}`);
    failed = true;
    continue;
  }
  if (canonical === null) {
    canonical = block;
    console.log(`= ${file}: каноник, ${block.split('\n').length} строк`);
    continue;
  }
  if (block === canonical) {
    console.log(`= ${file}: синхронно с каноником`);
  } else {
    failed = true;
    // Первый расходящийся блок — показать место расхождения
    const a = canonical.split('\n');
    const b = block.split('\n');
    let i = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
    console.error(`X ${file}: РАСХОЖДЕНИЕ с каноником (первое на строке ${i + 1} блока):`);
    console.error(`    каноник: ${JSON.stringify(a[i] ?? '(конец)')}`);
    console.error(`    файл:    ${JSON.stringify(b[i] ?? '(конец)')}`);
  }
}

if (failed) {
  console.error('\nСИНХРОНИЗАЦИЯ СЛОМАНА — приведи SYNC-блоки к канонику server/auth-core.ts.');
  process.exit(1);
}
console.log('\nOK: все SYNC-блоки соответствуют канонику.');
