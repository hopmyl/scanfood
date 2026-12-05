#!/usr/bin/env node
/**
 * Строгий CORS на api.scanrecipe.ru (запрос владельца 2026-12-06):
 * Access-Control-Allow-Origin только для собственных доменов СканРецепт.
 * Меняет блок CORS_HEADERS на helper setCors(res, origin) в шести
 * самодостаточных api-функциях (CORS — «собственная» часть, вне SYNC-блоков).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const FILES = ['scan.ts', 'auth.ts', 'auth-exchange.ts', 'account.ts', 'diary.ts', 'pay.ts'];

const HELPER = `/**
 * Строгий CORS (запрос владельца 2026-12-06): ACAO ставится только для
 * собственных доменов СканРецепт. У чужих origin заголовка нет — браузер
 * блокирует ответ; запросы без Origin (curl, мониторинг, вебхуки) CORS не
 * касается и продолжают работать. Вариация Origin учитывается кэшами (Vary).
 */
const ALLOWED_ORIGINS = new Set([
  'https://scanrecipe.ru',
  'https://www.scanrecipe.ru',
  'https://scanrecipe.online', // зеркало (deploy-online.sh)
]);

function setCors(res: ServerResponse, origin: string | undefined): void {
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
}`;

for (const name of FILES) {
  const file = join(ROOT, 'api', name);
  let text = readFileSync(file, 'utf8');
  const before = text;

  // 1) блок определения CORS_HEADERS → helper
  const defRe = /const CORS_HEADERS: Record<string, string> = \{[^}]*\};/;
  if (!defRe.test(text)) throw new Error(`${name}: не найден блок CORS_HEADERS`);
  text = text.replace(defRe, HELPER);

  // 2) точки применения → setCors(res, req.headers.origin)
  const USE = `    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);`;
  const useCount = text.split(USE).length - 1;
  if (useCount < 2) throw new Error(`${name}: ожидались ≥2 точки применения CORS, найдено ${useCount}`);
  text = text.split(USE).join(`    setCors(res, req.headers.origin);`);

  // 3) тип ServerResponse должен быть импортирован
  if (!/import type \{[^}]*\bServerResponse\b[^}]*\} from 'node:http';/.test(text)) {
    if (/import type \{ IncomingMessage \} from 'node:http';/.test(text)) {
      text = text.replace(
        `import type { IncomingMessage } from 'node:http';`,
        `import type { IncomingMessage, ServerResponse } from 'node:http';`,
      );
    } else {
      throw new Error(`${name}: не нашёл импорт node:http для дополнения типом ServerResponse`);
    }
  }

  writeFileSync(file, text);
  console.log(`${name}: helper поставлен, точек применения заменено: ${useCount}`);
}
console.log('OK');
