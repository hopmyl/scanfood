/**
 * Фотогенератор ПАРТИЙ блюд (скрытая зона, до проверки владельцем).
 *
 * Отличие от local-gen-batch.mjs: работает с папкой партии
 * scripts/batches/<имя>/ — читает manifest.json, кладёт фото в
 * scripts/batches/<имя>/photos/ (в public/dishes НИЧЕГО не пишется —
 * блюда остаются скрытыми из каталога, пока владелец не одобрит партию).
 *
 * Использование:  node scripts/gen-batch-photos.mjs 2026-12-winter-home
 * Результаты:     scripts/batches/<имя>/results.json (возобновляемо)
 * Правила приёма: критик photo-critic.mjs, PASS = score >= 7 и флаги чистые;
 * провал → 1 реролл; тайм-гард ~8.5 мин (лимит вызова песочницы 10 мин).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import ZAI from 'z-ai-web-dev-sdk';
import { critiquePhoto, isPass, flagsStr } from './photo-critic.mjs';
import { STYLE } from './gen-style.mjs';

const ROOT = '/home/z/my-project';
const batchName = process.argv[2];
if (!batchName) {
  console.error('Использование: node scripts/gen-batch-photos.mjs <имя-партии>');
  process.exit(1);
}
const DIR = path.join(ROOT, 'scripts', 'batches', batchName);
const PHOTOS = path.join(DIR, 'photos');
fs.mkdirSync(PHOTOS, { recursive: true });

const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));
const RES = path.join(DIR, 'results.json');
const prev = fs.existsSync(RES) ? JSON.parse(fs.readFileSync(RES, 'utf8')) : null;
const pass = prev?.pass ?? {};
const fail = prev?.fail ?? {};
const log = prev?.log ?? [];
const save = () =>
  fs.writeFileSync(RES, JSON.stringify({ at: new Date().toISOString(), pass, fail, log }, null, 2));

const todo = manifest.dishes.filter((d) => !pass[d.id] && !fail[d.id]);
console.log(
  `партия ${batchName}: всего ${manifest.dishes.length}, готово pass=${Object.keys(pass).length} fail=${Object.keys(fail).length}, осталось ${todo.length}`,
);

const zai = await ZAI.create();
const T0 = Date.now();
const LEFT_MS = 8.5 * 60 * 1000;

for (const dish of todo) {
  if (Date.now() - T0 > LEFT_MS) {
    console.log('тайм-гард: выхожу чисто — продолжи тем же вызовом');
    break;
  }
  const out = path.join(PHOTOS, `${dish.id}.png`);
  let best = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const prompt = dish.subject + STYLE;
    try {
      execSync(`z-ai image -p "${prompt.replace(/"/g, '\\"')}" -o "${out}" -s 1024x1024`, {
        stdio: 'pipe',
        timeout: 240000,
      });
    } catch (e) {
      log.push(`${dish.id} попытка${attempt}: генерация упала ${String(e.message).slice(0, 60)}`);
      continue;
    }
    const png = fs.readFileSync(out);
    const qa = await critiquePhoto(zai, png, dish.subject, { attempts: 1 });
    log.push(`${dish.id} попытка${attempt}: score=${qa.score} flags=${flagsStr(qa)} — ${qa.note}`);
    if (!best || qa.score > best.score) best = qa;
    if (isPass(qa)) break;
  }
  if (best && isPass(best)) {
    pass[dish.id] = { score: best.score, note: best.note };
    console.log(`✓ ${dish.id}: score=${best.score} PASS`);
  } else {
    fail[dish.id] = best ? `score=${best.score} flags=${flagsStr(best)} — ${best.note}` : 'генерация не удалась';
    console.log(`✗ ${dish.id}: ${fail[dish.id]}`);
  }
  save();
}

console.log(
  `\nИТОГ: pass=${Object.keys(pass).length}/${manifest.dishes.length}, fail=${Object.keys(fail).length}`,
);
