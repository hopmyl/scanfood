#!/usr/bin/env node
/**
 * РАЗОВАЯ миграция (2026-12-07): тексты PRO-рецептов из lib/pro-recipes-data.ts
 * инлайнятся в api/pro-recipe.ts между маркерами //<SYNC:pro-recipes-data>.
 *
 * Причина: живой деплой Vercel показал FUNCTION_INVOCATION_FAILED на
 * /api/pro-recipe — относительный импорт '../lib/pro-recipes-data' не
 * разрешается рантаймом (урок DEPLOY.md теперь известен и для чистых данных:
 * api-функция обязана быть самодостаточной ПОЛНОСТЬЮ).
 *
 *   node scripts/inline-pro-recipes-data.mjs && git rm lib/pro-recipes-data.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const libPath = join(ROOT, 'lib', 'pro-recipes-data.ts');
const targetPath = join(ROOT, 'api', 'pro-recipe.ts');

const lib = readFileSync(libPath, 'utf8');
const bodyStart = lib.indexOf('export interface ProIngredient');
if (bodyStart === -1) throw new Error('lib/pro-recipes-data.ts: не найден export interface ProIngredient');
const body = lib.slice(bodyStart).trimEnd();
const nRecipes = (body.match(/^  '[a-z0-9-]+': \{/gm) ?? []).length;

const BEGIN = '//<SYNC:pro-recipes-data>';
const END = '//</SYNC:pro-recipes-data>';
const importLine = "import { PRO_RECIPES } from '../lib/pro-recipes-data';";

let src = readFileSync(targetPath, 'utf8');
if (!src.includes(importLine)) {
  if (src.includes(BEGIN)) {
    console.log('api/pro-recipe.ts: блок уже инлайнен — ничего не делаю');
    process.exit(0);
  }
  throw new Error('api/pro-recipe.ts: не найдена строка импорта ../lib/pro-recipes-data');
}

const comment = `/* ==================== Тексты PRO-рецептов (генерирует scripts/strip-pro-recipes.mjs) ==================== */
/**
 * GENERATED-блок — не править руками. Источник данных: src/data/dishes.ts
 * (до вырезания). Живёт ВНУТРИ функции, потому что относительный импорт
 * (в т. ч. чистых данных из lib/) валит функцию с FUNCTION_INVOCATION_FAILED
 * на Vercel — проверено живым деплоем 2026-12-07.
 */
`;
const block = `${BEGIN}\n${comment}${body}\n${END}`;
src = src.replace(importLine, block);
writeFileSync(targetPath, src, 'utf8');
console.log(`api/pro-recipe.ts: инлайн ${nRecipes} рецептов, ${(block.length / 1024).toFixed(0)} KB блока`);
