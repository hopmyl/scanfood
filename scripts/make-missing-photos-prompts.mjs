/**
 * Файл промптов для ВСЕХ блюд без фото (после интеграции партии B01).
 * Порядок: сначала B01-доборка (japchae, carne-asada), затем кухни-пустышки
 * (индийская, корейская, мексиканская, итальянская, японская), затем остальные.
 * Формула: subject + сцена sceneFor(id) + хвост стиля v7 (конвейер сайта).
 * Запуск: node scripts/make-missing-photos-prompts.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/home/z/my-project';
const OUT = path.join(ROOT, 'download', 'промпты-нехватка-фото.md');

// ── 1. Сцена и стиль — точная копия конвейера ──
const ANGLES = [
  'camera at a slight 45-degree angle above the table',
  'straight-on eye-level camera angle',
  'top-down overhead camera angle looking straight down at the dish',
  'low camera angle close to the table surface',
  'camera at a gentle 30-degree angle close to the dish',
];
const TABLES = [
  'on a dark walnut wooden table',
  'on a rustic oak wooden table',
  'on a weathered dark wooden table',
  'on a beige linen cloth over a wooden table',
  'on a warm terracotta tiled table',
  'on a light pine wooden table',
];
const BACKGROUNDS = [
  'softly blurred cozy rustic kitchen in the background',
  'softly blurred dark wooden wall with linen textiles in the background',
  'warmly blurred kitchen shelves with jars and herbs in the background',
  'softly blurred bright window with sheer curtains in the background',
  'gently blurred dark dining room corner in the background',
];
function pick(arr, salt) {
  let h = 0;
  for (const c of salt) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return arr[h % arr.length];
}
function sceneFor(id) {
  return `${pick(ANGLES, id)}, ${pick(TABLES, id)}, ${pick(BACKGROUNDS, id)}`;
}
const STYLE_V7 =
  'real photograph of appetizing homemade comfort food, cozy rustic homestyle cooking, ' +
  'served on handmade glazed ceramic tableware, simple cutlery and a folded beige linen napkin beside the dish, ' +
  'a few raw ingredients and spices scattered around that naturally match this dish, ' +
  'warm natural side light from a kitchen window, golden warm tone, soft natural shadows, muted natural colors, ' +
  'matte realistic food textures: visible grains and crumb, uneven browning, slightly irregular homemade shapes, ' +
  'sauces with a light oil sheen, a few crumbs on the table, casual home snapshot look, ' +
  'unedited photo from a real home cook, shallow depth of field, 50mm lens look, static view of the table, ' +
  'not a render, not CGI, not 3D, not illustration, no text, no captions, no lettering, no watermark, ' +
  'plastic sheen, artificial gloss, oversharpened, hyperrealistic, 3d render, cgi, fake, synthetic, ' +
  'overly perfect, clinical, sterile, moody dark lighting, dramatic shadows.';

// ── 2. Pending-набор и данные блюд ──
mkdirSync2(path.join(ROOT, 'tmp-meta'));
await import('esbuild').then(async ({ build }) => {
  await build({
    entryPoints: ['src/data/dishes.ts'],
    outfile: 'tmp-meta/dishes.mjs',
    bundle: true,
    format: 'esm',
    logLevel: 'silent',
  });
});
const { DISHES, PENDING_PHOTO_IDS } = await import(path.join(ROOT, 'tmp-meta', 'dishes.mjs'));
const pending = [...PENDING_PHOTO_IDS];

// Имя и кухня каждого pending-блюда: парсим файлы данных (как make-hidden-prompts.mjs)
const DATA = path.join(ROOT, 'src/data');
const meta = new Map(); // id -> { nameRu, cuisine }
for (const f of fs.readdirSync(DATA).filter((x) => /^dishes.*\.ts$/.test(x))) {
  const txt = fs.readFileSync(path.join(DATA, f), 'utf8');
  const blockRe = /\n  \{\n    id: '([^']+)',([\s\S]*?)\n  \},/g;
  let m;
  while ((m = blockRe.exec(txt)) !== null) {
    const nameRu = (m[2].match(/nameRu: '([^']+)'/) ?? [])[1];
    const cuisine = (m[2].match(/cuisine: '(\w+)'/) ?? [])[1];
    if (nameRu) meta.set(m[1], { nameRu, cuisine });
  }
}
// Кухни базовых блюд из CUISINE_OVERRIDES (dishes.ts)
const baseTxt = fs.readFileSync(path.join(DATA, 'dishes.ts'), 'utf8');
const ov = baseTxt.match(/const CUISINE_OVERRIDES[\s\S]*?^};/m)?.[0] ?? '';
for (const mm of ov.matchAll(/(\w+): \[([^\]]+)\]/g)) {
  const [, c, list] = mm;
  for (const id of list.matchAll(/'([^']+)'/g)) {
    const e = meta.get(id[1]);
    if (e && !e.cuisine) e.cuisine = c;
  }
}

const subjects = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/photo-subjects.json'), 'utf8'));
const b01 = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/batches/2026-12-beef/manifest.json'), 'utf8'));
const b01Subj = Object.fromEntries(b01.dishes.map((d) => [d.id, d.subject]));

const CUISINE_RU = {
  russian: 'русская', mediterranean: 'средиземноморская', italian: 'итальянская',
  thai: 'тайская', chinese: 'китайская', japanese: 'японская',
  american: 'американская', mexican: 'мексиканская', indian: 'индийская', korean: 'корейская',
};

// ── 3. Порядок: B01 → худшие кухни → остальные ──
const B01_LEFT = ['japchae-beef', 'carne-asada'];
const STARVED = ['indian', 'korean', 'mexican', 'italian', 'japanese'];
const byCuisine = {};
for (const id of pending) {
  const c = meta.get(id)?.cuisine ?? 'russian';
  (byCuisine[c] ??= []).push(id);
}
const ordered = [
  ...B01_LEFT.filter((id) => pending.includes(id)),
  ...STARVED.flatMap((c) => (byCuisine[c] ?? []).filter((id) => !B01_LEFT.includes(id)).sort()),
  ...pending.filter((id) => !B01_LEFT.includes(id) && !STARVED.includes(meta.get(id)?.cuisine ?? 'russian')).sort(),
];

// ── 4. Генерация markdown ──
const lines = [];
lines.push('# СканРецепт — какие фото ещё нужны (и промпты для них)\n');
lines.push(`**Блюд без фото: ${pending.length}** · сгенерировано 2026-12-06 · стиль v7 (конвейер сайта)\n`);
lines.push('## Что это значит\n');
lines.push('Карточки без фото на сайте скрыты (решение от 31.10) — поэтому счётчик показывает только блюда с фото. Каждое новое фото автоматически добавляет блюдо в каталог при следующей сборке.\n');
lines.push('## С чего начать (приоритет)\n');
lines.push('1. **Доборка партии «Говядина × 30»** — 2 промпта (чапче и карне асада): фото уже ждут рецепт, добавятся мгновенно.');
lines.push('2. **Кухни-пустышки** — индийская, корейская, мексиканская, итальянская, японская: там до 30 готовых рецептов, скрытых без фото. Каждое фото открывает блюдо «на всю кухню».');
lines.push('3. Остальные — в любом порядке.\n');
lines.push('## Как пользоваться (Gemini / Nano Banana)\n');
lines.push('1. Копируй промпт **целиком**; кадр — квадрат 1:1 (1024×1024 или выше).');
lines.push('2. Файл сохраняй как `public/dishes/<id>.jpg` — id указан у каждого промпта, имя менять нельзя.');
lines.push('3. Без текста, логотипов и водяных знаков на фото.');
lines.push('4. Присылай пачками по 10–15 — прогоню через критика и включу в сборку.\n');
lines.push('## Состав по кухням\n');
lines.push('| Кухня | Без фото |');
lines.push('|---|---|');
for (const [c, ids] of Object.entries(byCuisine).sort((a, b) => b[1].length - a[1].length)) {
  lines.push(`| ${CUISINE_RU[c] ?? c} | ${ids.length} |`);
}
lines.push('');
lines.push('---\n');

let i = 0;
for (const id of ordered) {
  const e = meta.get(id) ?? { nameRu: id, cuisine: 'russian' };
  const subj = b01Subj[id] ?? subjects[id];
  if (!subj) {
    console.error(`!! нет subject для ${id}`);
    continue;
  }
  i++;
  const tag = B01_LEFT.includes(id) ? ' · **доборка B01**' : '';
  lines.push(`### ${i}. \`${id}\` — ${e.nameRu}`);
  lines.push('');
  lines.push(`*Кухня: ${CUISINE_RU[e.cuisine] ?? e.cuisine}${tag} · файл: \`public/dishes/${id}.jpg\`*`);
  lines.push('');
  lines.push('```text');
  lines.push(`${subj}, ${sceneFor(id)}, ${STYLE_V7}`);
  lines.push('```');
  lines.push('');
}

fs.writeFileSync(OUT, lines.join('\n'));
console.log(`готово: ${OUT} — ${i} промптов (из ${pending.length} pending)`);

function mkdirSync2(p) {
  fs.mkdirSync(p, { recursive: true });
}
