#!/usr/bin/env node
/**
 * Безопасность пайволла (запрос владельца 2026-12-06):
 * тексты ингредиентов и шагов PRO-рецептов НЕ должны уходить в статический
 * JS-бандл на GitHub Pages — их отдаёт api/pro-recipe.ts после проверки
 * подписки/триала на сервере.
 *
 * Скрипт делает (однократно, идемпотентно):
 *  1) собирает полные тексты всех PRO-блюд (PRO_DISH_IDS) из текущей базы
 *     через esbuild-бандл src/data/dishes.ts;
 *  2) инлайнит тексты рецептов в api/pro-recipe.ts между маркерами
 *     //<SYNC:pro-recipes-data> … //</SYNC:pro-recipes-data> (в клиентскую
 *     сборку не попадает). НЕ выносить в отдельный файл с относительным
 *     импортом: рантайм Vercel не разрешает его даже для чистых данных —
 *     FUNCTION_INVOCATION_FAILED, проверено живым деплоем 2026-12-07.
 *  3) генерирует src/data/protein-tags.ts — теги белка для фильтра
 *     «говядина/свинина/баранина/фарш» (считаются ДО вырезания текстов);
 *  4) правит src/data/*.ts: у PRO-блюд ingredients/steps заменяются на []
 *     (точечно, через позиции AST TypeScript — форматирование не трогается),
 *     рядом добавляются ingCount/stepCount для витрины пайволла.
 *
 * Повторный запуск безопасен: пустые ingredients пропускаются, серверный файл
 * не перегенерируется (иначе данные потерялись бы).
 */
import { build } from 'esbuild';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'src', 'data');
const TMP = '/tmp/prostrip';

// ---------- 1. Полные данные ДО правок ----------
await build({
  entryPoints: [join(DATA_DIR, 'dishes.ts')],
  outfile: join(TMP, 'dishes.mjs'),
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
});
const { ALL_DISHES, PRO_DISH_IDS, DISHES } = await import(join(TMP, 'dishes.mjs'));

const PRO_IDS = [...PRO_DISH_IDS];
const byId = new Map(ALL_DISHES.map((d) => [d.id, d]));
const recipes = new Map();
let pendingStripped = 0;
for (const id of PRO_IDS) {
  const d = byId.get(id);
  if (!d) throw new Error(`PRO-блюдо ${id} не найдено в ALL_DISHES`);
  if (d.ingredients.length === 0 && d.steps.length === 0) {
    pendingStripped++; // уже вырезано прошлым запуском
    continue;
  }
  recipes.set(id, {
    ingredients: d.ingredients.map((i) => ({
      name: i.name,
      ...(i.qty !== undefined ? { qty: i.qty } : {}),
      ...(i.unit !== undefined ? { unit: i.unit } : {}),
      ...(i.note !== undefined ? { note: i.note } : {}),
    })),
    steps: d.steps,
  });
}
const withPhoto = PRO_IDS.filter((id) => DISHES.some((d) => d.id === id)).length;
console.log(`PRO-блюд: ${PRO_IDS.length} (в каталоге ${withPhoto}); текстов в базе: ${recipes.size}; уже вырезано: ${pendingStripped}`);

// ---------- 2. Теги белка для фильтра «Мясо: говядина/свинина/баранина/фарш» ----------
/**
 * Ключи консервативные: неоднозначные продукты («сосиски», колбасы без вида мяса)
 * тегов не получают. Птица — отдельная категория каталога (chicken), рыба — fish.
 */
const PROTEIN_KEYS = {
  beef: ['говядин', 'говяж', 'рибай', 'телят'],
  pork: ['свин', 'бекон', 'ветчин', 'пепперони', 'буженин', 'карбонад'],
  lamb: ['баранин', 'баран', 'ягня', 'бараний', 'люля'],
  mince: ['фарш', 'фрикадель', 'тефтел', 'биточк', 'кнели'],
};
const proteinOf = (names) => {
  const tags = [];
  for (const [tag, keys] of Object.entries(PROTEIN_KEYS)) {
    if (names.some((n) => keys.some((k) => n.includes(k)))) tags.push(tag);
  }
  return tags;
};
/** id → теги белка: для всех блюд по ПОЛНЫМ ингредиентам (до вырезания PRO) */
const proteinMap = new Map();
for (const d of ALL_DISHES) {
  const tags = proteinOf(d.ingredients.map((i) => i.name.toLowerCase()));
  if (tags.length > 0) proteinMap.set(d.id, tags);
}
const tagStat = {};
for (const t of Object.values(proteinMap)) for (const x of t) tagStat[x] = (tagStat[x] ?? 0) + 1;
console.log('теги белка:', JSON.stringify(tagStat));

// ---------- 3. Инлайн данных в api/pro-recipe.ts (только если есть что переносить) ----------
const TARGET = join(ROOT, 'api', 'pro-recipe.ts');
const BEGIN = '//<SYNC:pro-recipes-data>';
const END = '//</SYNC:pro-recipes-data>';
if (recipes.size > 0) {
  /** Объектный литерал ингредиента без кавычек на ключах — как в src/data */
  const ingLit = (i) => {
    const parts = [`name: ${JSON.stringify(i.name)}`];
    if (i.qty !== undefined) parts.push(`qty: ${i.qty}`);
    if (i.unit !== undefined) parts.push(`unit: ${JSON.stringify(i.unit)}`);
    if (i.note !== undefined) parts.push(`note: ${JSON.stringify(i.note)}`);
    return `{ ${parts.join(', ')} }`;
  };
  const entries = [...recipes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => {
    const ings = r.ingredients.map((i) => `      ${ingLit(i)},`).join('\n');
    const steps = r.steps.map((s) => `      ${JSON.stringify(s)},`).join('\n');
    return `  '${id}': {\n    ingredients: [\n${ings}\n    ],\n    steps: [\n${steps}\n    ],\n  },`;
  });
  const body = `export interface ProIngredient {
    name: string;
    qty?: number;
    unit?: string;
    note?: string;
  }

  export interface ProRecipe {
    ingredients: ProIngredient[];
    steps: string[];
  }

  export const PRO_RECIPES: Record<string, ProRecipe> = {
  ${entries.join('\n')}
  };
  `;
  let target = readFileSync(TARGET, 'utf8');
  if (!target.includes(BEGIN) || !target.includes(END)) {
    throw new Error('api/pro-recipe.ts: нет маркеров //<SYNC:pro-recipes-data>');
  }
  const bStart = target.indexOf(BEGIN);
  const bEnd = target.indexOf(END);
  target = target.slice(0, bStart + BEGIN.length) + '\n' + body.trim() + '\n' + target.slice(bEnd);
  writeFileSync(TARGET, target, 'utf8');
  console.log(`api/pro-recipe.ts: инлайн ${recipes.size} рецептов, ${(body.length / 1024).toFixed(0)} KB`);
} else if (!readFileSync(TARGET, 'utf8').includes('export const PRO_RECIPES')) {
  throw new Error('Тексты уже вырезаны, но в api/pro-recipe.ts нет блока PRO_RECIPES — данных для эндпоинта нет!');
} else {
  console.log('api/pro-recipe.ts: блок PRO_RECIPES уже заполнен — файл не трогаю');
}

// ---------- 4. Генерация src/data/protein-tags.ts ----------
const tagsBody = `// GENERATED FILE — не править руками.
// Источник: scripts/strip-pro-recipes.mjs — теги белка для фильтра каталога
// «Мясо»: говядина / свинина / баранина / фарш. Считались по полным
// ингредиентам (в т.ч. до вырезания PRO-текстов); у блюд вне карты теги
// вычисляются на лету в dishes.ts (dishProteins).
export const PROTEIN_TAG_MAP: Readonly<Record<string, readonly string[]>> = {
${[...proteinMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, tags]) => `  '${id}': [${tags.map((t) => `'${t}'`).join(', ')}],`).join('\n')}
};
`;
writeFileSync(join(DATA_DIR, 'protein-tags.ts'), tagsBody);
console.log(`src/data/protein-tags.ts: ${proteinMap.size} блюд с тегами`);

// ---------- 5. Вырезание текстов из src/data/*.ts (позиционные правки) ----------
if (recipes.size === 0) {
  console.log('Вырезать нечего — src/data уже очищён');
} else {
  const files = [
    join(DATA_DIR, 'dishes.ts'),
    ...['dishes-more', 'dishes-extra-a', 'dishes-extra-b', 'dishes-extra-c', 'dishes-beef',
      'dishes-world', 'dishes-world-med-a', 'dishes-world-med-b', 'dishes-world-thai-a',
      'dishes-world-thai-b', 'dishes-world-chinese-a', 'dishes-world-chinese-b',
      'dishes-world-usa-a', 'dishes-world-usa-b', 'dishes-world-jpn-a', 'dishes-world-jpn-b',
      'dishes-world-mex-a', 'dishes-world-mex-b', 'dishes-world-ind-a', 'dishes-world-ind-b',
      'dishes-world-ita-a', 'dishes-world-ita-b', 'dishes-world-kor', 'dishes-hidden-100',
      'dishes-regional-100']
      .map((n) => join(DATA_DIR, `${n}.ts`)),
  ];
  let touched = 0;
  let strippedDishes = 0;
  for (const file of files) {
    if (!existsSync(file)) throw new Error(`нет файла ${file}`);
    const original = readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, original, ts.ScriptTarget.Latest, /*setParentNodes*/ true);
    /** PropertyAssignment блюда к замене: [start, end, replacement] */
    const edits = [];
    const visit = (node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const props = new Map(node.properties.filter(ts.isPropertyAssignment).map((p) => [String(p.name?.getText?.() ?? p.name?.escapedText ?? ''), p]));
        const idProp = props.get('id');
        if (idProp && ts.isStringLiteral(idProp.initializer) && recipes.has(idProp.initializer.text)) {
          const ingProp = props.get('ingredients');
          const stepsProp = props.get('steps');
          if (!ingProp || !stepsProp) throw new Error(`${basename(file)}: у ${idProp.initializer.text} нет ingredients/steps`);
          const isEmptyArray = (p) => ts.isArrayLiteralExpression(p.initializer) && p.initializer.elements.length === 0;
          if (!isEmptyArray(ingProp)) {
            const rec = recipes.get(idProp.initializer.text);
            edits.push([ingProp.getStart(), ingProp.getEnd(), `ingredients: [], ingCount: ${rec.ingredients.length}`]);
            edits.push([stepsProp.getStart(), stepsProp.getEnd(), `steps: [], stepCount: ${rec.steps.length}`]);
            strippedDishes++;
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (edits.length === 0) continue;
    edits.sort((a, b) => b[0] - a[0]); // с конца — позиции не съезжают
    let text = original;
    for (const [start, end, replacement] of edits) {
      text = text.slice(0, start) + replacement + text.slice(end);
    }
    writeFileSync(file, text);
    touched++;
    console.log(`${basename(file)}: замен ${edits.length / 2}`);
  }
  console.log(`ИТОГО: вырезано блюд ${strippedDishes}, файлов изменено ${touched}`);
}
