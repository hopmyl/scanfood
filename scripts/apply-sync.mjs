#!/usr/bin/env node
/**
 * apply-sync: разносит каноник server/auth-core.ts (блок между маркерами
 * //<SYNC:auth-core> … //</SYNC:auth-core>) в api/auth.ts, api/scan.ts и
 * api/admin.ts, заменяя содержимое их SYNC-блоков. Парный инструмент к
 * check-api-sync.mjs (тот только сверяет).
 *
 * ⚠️ После правки server/auth-core.ts запускай:
 *   node scripts/apply-sync.mjs && node scripts/check-api-sync.mjs
 * и затем правь только «собственную» (вне блока) часть api-файлов.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANONIC = 'server/auth-core.ts';
const TARGETS = ['api/auth.ts', 'api/scan.ts', 'api/admin.ts'];

const BEGIN = '//<SYNC:auth-core>';
const END = '//</SYNC:auth-core>';

/** Блок без строки-маркера BEGIN (в файл вставляется с собственной строки) */
function canonicalBlock(src, file) {
  const startRe = /^\/\/<SYNC:auth-core>$/m;
  const endRe = /^\/\/<\/SYNC:auth-core>$/m;
  const start = src.search(startRe);
  const end = src.search(endRe);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`${file}: SYNC-маркеры не найдены`);
  }
  // содержимое: от начала строки после BEGIN до начала строки END
  const bodyStart = src.indexOf('\n', start) + 1;
  return src.slice(bodyStart, end); // включая завершающий \n перед END
}

const canonSrc = readFileSync(path.join(root, CANONIC), 'utf8');
let block = canonicalBlock(canonSrc, CANONIC);

/**
 * В канонике импорт node:crypto живёт ВНЕ блока (server-файл обычный модуль),
 * а api-функции самодостаточные — импорт должен стоять ВНУТРИ их SYNC-блока
 * (check-api-sync при сверке строки import отбрасывает). Если блок каноника
 * сам не содержит импорта — добавляем канонический.
 */
const CRYPTO_IMPORT =
  "import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';\n";
if (!/^import\s/m.test(block)) block = CRYPTO_IMPORT + block;

for (const file of TARGETS) {
  const p = path.join(root, file);
  const src = readFileSync(p, 'utf8');
  const start = src.search(/^\/\/<SYNC:auth-core>$/m);
  const end = src.search(/^\/\/<\/SYNC:auth-core>$/m);
  if (start === -1 || end === -1 || end < start) {
    console.error(`X ${file}: SYNC-маркеры не найдены`);
    process.exitCode = 1;
    continue;
  }
  const bodyStart = src.indexOf('\n', start) + 1;
  const updated = src.slice(0, bodyStart) + block + src.slice(end);
  writeFileSync(p, updated, 'utf8');
  console.log(`= ${file}: SYNC-блок заменён на каноник (${block.split('\n').length - 1} строк)`);
}
console.log('\nГотово. Теперь запусти: node scripts/check-api-sync.mjs');
