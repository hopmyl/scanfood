#!/usr/bin/env node
/**
 * apply-sync: разносит каноники из server/ в api-файлы, заменяя содержимое
 * их SYNC-блоков. Парный инструмент к check-api-sync.mjs (тот только сверяет).
 *
 *   auth-core  (server/auth-core.ts)  → api/auth.ts, api/scan.ts, api/admin.ts,
 *                                       api/auth-yandex.ts, api/auth-exchange.ts,
 *                                       api/account.ts, api/diary.ts, api/pay.ts,
 *                                       api/pay-webhook.ts
 *   oauth-core (server/oauth-core.ts) → api/auth-yandex.ts, api/auth-exchange.ts
 *   robokassa-core (server/robokassa-core.ts) → api/pay.ts, api/pay-webhook.ts
 *
 * ⚠️ После правки каноников запускай:
 *   node scripts/apply-sync.mjs && node scripts/check-api-sync.mjs
 * и затем правь только «собственную» (вне блока) часть api-файлов.
 *
 * Импорт node:crypto: в канониках он живёт ВНЕ блока, а api-функции
 * самодостаточные — импорт должен стоять ВНУТРИ их SYNC-блока. Правило
 * подстановки: если блок сам не содержит import и в файле ЕЩЁ НЕТ
 * crypto-импорта (файл с двумя блоками получает его один раз), добавляем.
 * check-api-sync при сверке строки import отбрасывает.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CANONICS = [
  {
    marker: 'auth-core',
    file: 'server/auth-core.ts',
    importLine: "import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';\n",
    targets: [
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
    file: 'server/robokassa-core.ts',
    importLine: "import { createHash, timingSafeEqual as rkTimingSafeEqual } from 'node:crypto';\n",
    targets: [
      'api/pay.ts',
      'api/pay-webhook.ts',
    ],
  },
  {
    marker: 'oauth-core',
    file: 'server/oauth-core.ts',
    importLine: "import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';\n",
    targets: [
      'api/auth-yandex.ts',
      'api/auth-exchange.ts',
    ],
  },
];

/** Блок без строки-маркера BEGIN (в файл вставляется с собственной строки) */
function canonicalBlock(src, label) {
  const startRe = new RegExp(`^//<SYNC:${label}>$`, 'm');
  const endRe = new RegExp(`^//</SYNC:${label}>$`, 'm');
  const start = src.search(startRe);
  const end = src.search(endRe);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`${label}: SYNC-маркеры не найдены`);
  }
  const bodyStart = src.indexOf('\n', start) + 1;
  return src.slice(bodyStart, end); // включая завершающий \n перед END
}

/** true — вне блока уже импортированы ВСЕ имена из importLine (напр., admin.ts импортирует только createHash) */
function outsideHasAllNames(outside, importLine) {
  const names = (importLine.match(/\{([^}]+)\}/) ?? [])[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return names.every((n) =>
    new RegExp(`import\\s*\\{[^}]*\\b${n}\\b[^}]*\\}\\s*from\\s*['\"]node:crypto['\"]`).test(outside),
  );
}

let failed = false;
for (const cfg of CANONICS) {
  const canonSrc = readFileSync(path.join(root, cfg.file), 'utf8');
  let block = canonicalBlock(canonSrc, cfg.marker);

  for (const file of cfg.targets) {
    const p = path.join(root, file);
    let src = readFileSync(p, 'utf8');
    const beginRe = new RegExp(`^//<SYNC:${cfg.marker}>$`, 'm');
    const endRe = new RegExp(`^//</SYNC:${cfg.marker}>$`, 'm');
    const start = src.search(beginRe);
    const end = src.search(endRe);
    if (start === -1 || end === -1 || end < start) {
      console.error(`X ${file}: SYNC-маркеры ${cfg.marker} не найдены`);
      process.exitCode = 1;
      failed = true;
      continue;
    }
    // Импорт crypto — один на файл: второй блок того же файла его не дублирует.
    // Проверяем файл БЕЗ заменяемого блока и ПОИМЁННО: admin.ts вне блока
    // импортирует только createHash — этого мало для блока (регресс 2026-12-03).
    let body = block;
    const outside = src.slice(0, start) + src.slice(end);
    if (!/^import\s/m.test(body) && !outsideHasAllNames(outside, cfg.importLine)) {
      body = cfg.importLine + body;
    }
    const bodyStart = src.indexOf('\n', start) + 1;
    src = src.slice(0, bodyStart) + body + src.slice(end);
    writeFileSync(p, src, 'utf8');
    console.log(`= ${file}: SYNC:${cfg.marker} → каноник (${body.split('\n').length - 1} строк)`);
  }
}

if (!failed) console.log('\nГотово. Теперь запусти: node scripts/check-api-sync.mjs');
