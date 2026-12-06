// Проверка покрытия фильтров: у каждой категории блюд есть путь в фильтры?
// meat-блюда без тегов белка не попадут ни в «Категорию», ни в «Мясо».
import fs from 'node:fs';
import { readdirSync } from 'node:fs';

const dir = '/home/z/my-project/src/data';
const files = readdirSync(dir).filter((f) => /^dishes.*\.ts$/.test(f));
let dishesSrc = '';
for (const f of files) dishesSrc += fs.readFileSync(`${dir}/${f}`, 'utf8');
const tagsSrc = fs.readFileSync(`${dir}/protein-tags.ts`, 'utf8');

const bakedKeys = new Set([...tagsSrc.matchAll(/'([\w-]+)': \[/g)].map((m) => m[1]));

const KEYS = {
  beef: ['говядин', 'говяж', 'рибай', 'телят'],
  pork: ['свин', 'бекон', 'ветчин', 'пепперони', 'буженин', 'карбонад'],
  lamb: ['баранин', 'баран', 'ягня', 'бараний', 'люля'],
  mince: ['фарш', 'фрикадель', 'тефтел', 'биточк', 'кнели'],
};

const re = /id: '([\w-]+)',[\s\S]{0,2500}?category: '(\w+)'/g;
const dishes = [];
let m;
while ((m = re.exec(dishesSrc))) {
  const block = m[0];
  const ingredients = [...block.matchAll(/(?<![A-Za-z])name: '([^']+)'/g)].map((x) =>
    x[1].toLowerCase(),
  );
  dishes.push({ id: m[1], category: m[2], ingredients });
}

const byCat = {};
for (const d of dishes) byCat[d.category] = (byCat[d.category] ?? 0) + 1;
console.log('Всего блюд в бандле:', dishes.length);
console.log('По категориям:', byCat);

// критично только для category 'meat': без тега блюдо недостижимо ни в «Категорию», ни в «Мясо»
const meatNoTags = [];
for (const d of dishes) {
  if (d.category !== 'meat') continue;
  if (bakedKeys.has(d.id)) continue;
  const tags = Object.entries(KEYS)
    .filter(([, ks]) => d.ingredients.some((n) => ks.some((k) => n.includes(k))))
    .map(([t]) => t);
  if (tags.length === 0) meatNoTags.push(`${d.id}`);
}
console.log('\nmeat-блюд без тегов белка (недостижимы в «Мясо»):', meatNoTags.length);
if (meatNoTags.length) console.log(meatNoTags.join('\n'));
