/**
 * Сверка КБЖУ каталога с ингредиентами (аудит 2026-12-04: «сбитые калории»).
 * Считает ккал/Б/Ж/У на 1 порцию по таблице продуктов и сравнивает с dish.kcal/bju.
 * Запуск: node scripts/kcal-check.mjs
 */
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';

mkdirSync('/tmp/kcal', { recursive: true });
await build({
  entryPoints: ['src/data/dishes.ts'],
  outfile: '/tmp/kcal/dishes.mjs',
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
});
const { DISHES: ALL_DISHES } = await import('/tmp/kcal/dishes.mjs');

/** Пищевая ценность на 100 г съедобной части: [ккал, Б, Ж, У]; шт — вес 1 шт в г */
const NUT = {
  'творог 9%': [159, 16.7, 9, 2.9],
  'творог': [130, 16, 6, 3],
  'яйцо': [157, 12.7, 11.5, 0.7],
  'яйца': [157, 12.7, 11.5, 0.7],
  'мука': [331, 10.3, 1.1, 68.9],
  'сахар': [387, 0, 0, 99.7],
  'сметана': [204, 2.8, 20, 3.4],
  'ягоды': [45, 0.8, 0.4, 9],
  'куриные бёдра': [185, 16, 13.4, 0],       // на 100 г съедобного (с кожей), костный выход ~0.7
  'куриное бедро': [185, 16, 13.4, 0],
  'курица': [137, 20.8, 5.6, 0],
  'куриная грудка': [110, 23.6, 1.9, 0],
  'лапша': [344, 10.5, 1.1, 71],
  'макароны': [344, 10.5, 1.1, 71],
  'спагетти': [344, 10.5, 1.1, 71],
  'морковь': [32, 1.3, 0.1, 6.9],
  'лук': [41, 1.1, 0.2, 8.2],
  'томаты в собственном соку': [20, 0.9, 0.2, 4.2],
  'помидоры': [20, 0.9, 0.2, 3.9],
  'болгарский перец': [27, 1.3, 0.1, 5.3],
  'фета': [264, 14.2, 21.3, 2.5],
  'сыр твёрдый': [364, 24.4, 29.5, 0.8],
  'сыр': [350, 22, 27, 2],
  'ветчина': [222, 15, 16.8, 1.5],
  'хлеб цельнозерновой': [244, 10, 3.4, 40.5],
  'хлеб': [265, 8.9, 3.3, 49],
  'авокадо': [160, 2, 14.7, 8.5],
  'лимонный сок': [22, 0.4, 0.2, 4.4],
  'лимон': [30, 0.7, 0.2, 6.4],
  'овсяные хлопья': [368, 12.3, 7.2, 62],
  'молоко или вода': [60, 3.2, 3.2, 4.8],    // молоко 2.5% (вода — меньше, считаем молоко)
  'молоко': [60, 3.2, 3.2, 4.8],
  'банан': [89, 1.1, 0.3, 22.8],
  'яблоко': [52, 0.3, 0.2, 13.8],
  'грецкие орехи': [654, 15.2, 65.2, 7],
  'мёд': [304, 0.3, 0, 82.3],
  'рис': [344, 6.7, 0.7, 78],
  'картофель': [77, 2, 0.1, 17],
  'масло оливковое': [884, 0, 100, 0],
  'масло сливочное': [748, 0.5, 82.5, 0.8],
  'масло растительное': [884, 0, 100, 0],
  'говядина': [187, 18.9, 12.4, 0],
  'свинина': [259, 16, 21.6, 0],
  'фарш': [240, 16, 19, 0.5],
  'куревые бёдра': [185, 16, 13.4, 0],
};
/** Вес 1 шт в граммах */
const UNIT_G = {
  'яйцо': 55, 'яйца': 55,
  'лук': 75, 'морковь': 75, 'болгарский перец': 120,
  'банан': 120, 'яблоко': 180, 'лимон': 100, 'авокадо': 200,
  'помидоры': 120, 'огурец': 110, 'огурцы': 110,
};
/** Меры объёма в граммах */
const MEASURE_G = { 'ст. л.': 14, 'ч. л.': 6, 'ст.л.': 14, 'ч.л.': 6 };
/** Костные продукты: съедобная доля от веса */
const BONE = { 'куриные бёдра': 0.7, 'куревые бёдра': 0.7 };

const findNut = (name) => {
  const n = name.toLowerCase();
  for (const key of Object.keys(NUT).sort((a, b) => b.length - a.length)) {
    if (n.includes(key)) return { key, ...pack(NUT[key]) };
  }
  return null;
};
const pack = (v) => ({ kcal: v[0], p: v[1], f: v[2], c: v[3] });

function calcDish(dish) {
  let kcal = 0, p = 0, f = 0, c = 0;
  let unmapped = [];
  for (const ing of dish.ingredients) {
    const nut = findNut(ing.name);
    if (!nut) { unmapped.push(ing.name); continue; }
    let grams = 0;
    if (ing.qty !== undefined) {
      if (ing.unit === 'г' || ing.unit === 'мл') grams = ing.qty;
      else if (ing.unit === 'шт') grams = ing.qty * (UNIT_G[nut.key] ?? 0);
      else grams = ing.qty * (MEASURE_G[ing.unit] ?? 0);
    } else if (ing.note) {
      const m = /(\d+)\s*(ст\. ?л|ч\. ?л)/i.exec(ing.note);
      if (m) grams = Number(m[1]) * (MEASURE_G[m[2].replace(' ', '.').replace('..', '.')] ?? MEASURE_G['ст. л.']);
    }
    if (grams <= 0) { unmapped.push(`${ing.name} (нет веса)`); continue; }
    grams *= BONE[nut.key] ?? 1;
    kcal += (nut.kcal * grams) / 100;
    p += (nut.p * grams) / 100;
    f += (nut.f * grams) / 100;
    c += (nut.c * grams) / 100;
  }
  return { kcal: Math.round(kcal), p: Math.round(p), f: Math.round(f), c: Math.round(c), unmapped };
}

const TARGETS = new Set(['cottage-cheese-pancakes', 'shakshuka', 'chicken-noodle-soup']);
const rows = [];
for (const d of ALL_DISHES) {
  const r = calcDish(d);
  if (TARGETS.has(d.id)) {
    console.log(`\n=== ${d.nameRu} (${d.id}) ===`);
    console.log(`заявлено: ${d.kcal} ккал, Б ${d.bju.p} / Ж ${d.bju.f} / У ${d.bju.c}`);
    console.log(`по ингредиентам: ${r.kcal} ккал, Б ${r.p} / Ж ${r.f} / У ${r.c}`);
    console.log(`ингредиенты: ${d.ingredients.map(i => `${i.name}${i.qty ? ` ${i.qty}${i.unit ?? ''}` : ''}`).join('; ')}`);
    if (r.unmapped.length) console.log(`не учтено: ${r.unmapped.join(', ')}`);
  } else if (r.unmapped.length === 0 && d.kcal > 0) {
    const dev = Math.abs(r.kcal - d.kcal) / d.kcal;
    if (dev >= 0.4) rows.push([d.id, d.nameRu, d.kcal, r.kcal]);
  }
}
if (rows.length) {
  console.log('\n=== Расхождения ≥40% (все ингредиенты удалось посчитать) ===');
  for (const [id, name, kcal, calc] of rows.sort((a, b) => Math.abs(b[3]-b[2]) - Math.abs(a[3]-a[2]))) {
    console.log(`${id} | ${name} | заявлено ${kcal} → расчёт ${calc}`);
  }
}
