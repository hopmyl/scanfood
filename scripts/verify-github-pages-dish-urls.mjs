#!/usr/bin/env node
/**
 * Проверка артефактов под clean URLs GitHub Pages: /dish/<id> ← dish/<id>.html.
 * Живое поведение Pages подтверждаем эталоном simonw.github.io (тот же server: GitHub.com).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ids = ['shakshuka', 'caesar-salad'];

function assert(cond, msg) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

for (const id of ids) {
  const file = resolve(ROOT, 'dist/dish', `${id}.html`);
  assert(existsSync(file), `нет файла ${file}`);
  const html = readFileSync(file, 'utf8');
  assert(html.includes('application/ld+json'), `${id}: нет JSON-LD`);
  assert(html.includes(`https://scanrecipe.ru/dish/${id}`), `${id}: нет canonical URL`);
  assert(html.includes('<h1>'), `${id}: нет H1`);
  assert(html.includes('<h2>Ингредиенты</h2>'), `${id}: нет ингредиентов`);
  assert(
    html.includes(`https://scanrecipe.ru/share-cards/${id}.jpg`),
    `${id}: og:image должен указывать на карточку рецепта`,
  );
  assert(existsSync(resolve(ROOT, 'dist/share-cards', `${id}.jpg`)), `${id}: нет dist/share-cards/${id}.jpg`);
  console.log(`ok dist/dish/${id}.html (sitemap URL /dish/${id})`);
}

const ref = await fetch('https://simonw.github.io/playing-with-github-pages/folder/baz', {
  method: 'HEAD',
  redirect: 'manual',
});
assert(ref.status === 200, `эталон GitHub Pages недоступен: ${ref.status}`);
assert((ref.headers.get('server') || '').includes('GitHub'), 'эталон не на GitHub Pages');
console.log('ok GitHub Pages clean URL reference /folder/baz → 200 (folder/baz.html)');

console.log('verify-github-pages-dish-urls: все проверки пройдены');