#!/usr/bin/env python3
# Партия 2026-12-beef «Говядина × 30»: промпты для ручной генерации фото владельцем
# (Gemini/Nano Banana) + манифест партии для интеграции.
# Формула промпта = subject + сцена sceneFor(id) (ротация по хэшу id, как в
# generate-dish-photos.mjs) + хвост стиля v7 (как в make-remaining-prompts-txt.py).
# Запуск: python3 scripts/make-beef-prompts.py
import json, os

ROOT = '/home/z/my-project'
OUT_MD = os.path.join(ROOT, 'download', 'промпты-говядина-30блюд.md')
OUT_MANIFEST = os.path.join(ROOT, 'scripts', 'batches', '2026-12-beef', 'manifest.json')

# --- сцена: точная копия sceneFor(id) из конвейера generate-dish-photos.mjs ---
ANGLES = [
    'camera at a slight 45-degree angle above the table',
    'straight-on eye-level camera angle',
    'top-down overhead camera angle looking straight down at the dish',
    'low camera angle close to the table surface',
    'camera at a gentle 30-degree angle close to the dish',
]
TABLES = [
    'on a dark walnut wooden table',
    'on a rustic oak wooden table',
    'on a weathered dark wooden table',
    'on a beige linen cloth over a wooden table',
    'on a warm terracotta tiled table',
    'on a light pine wooden table',
]
BACKGROUNDS = [
    'softly blurred cozy rustic kitchen in the background',
    'softly blurred dark wooden wall with linen textiles in the background',
    'warmly blurred kitchen shelves with jars and herbs in the background',
    'softly blurred bright window with sheer curtains in the background',
    'gently blurred dark dining room corner in the background',
]

def pick(arr, salt):
    h = 0
    for c in salt:
        h = (h * 31 + ord(c)) & 0xFFFFFFFF
    return arr[h % len(arr)]

def scene_for(dish_id):
    return f'{pick(ANGLES, dish_id)}, {pick(TABLES, dish_id)}, {pick(BACKGROUNDS, dish_id)}'

# --- хвост стиля v7 (дословно из make-remaining-prompts-txt.py, без сцены) ---
STYLE_V7 = (
    'real photograph of appetizing homemade comfort food, cozy rustic homestyle cooking, '
    'served on handmade glazed ceramic tableware, simple cutlery and a folded beige linen napkin beside the dish, '
    'a few raw ingredients and spices scattered around that naturally match this dish, '
    'warm natural side light from a kitchen window, golden warm tone, soft natural shadows, muted natural colors, '
    'matte realistic food textures: visible grains and crumb, uneven browning, slightly irregular homemade shapes, '
    'sauces with a light oil sheen, a few crumbs on the table, casual home snapshot look, '
    'unedited photo from a real home cook, shallow depth of field, 50mm lens look, static view of the table, '
    'not a render, not CGI, not 3D, not illustration, no text, no captions, no lettering, no watermark, '
    'plastic sheen, artificial gloss, oversharpened, hyperrealistic, 3d render, cgi, fake, synthetic, '
    'overly perfect, clinical, sterile, moody dark lighting, dramatic shadows.'
)

def prompt_for(dish_id, subject):
    return f'{subject}, {scene_for(dish_id)}, {STYLE_V7}'

# --- 30 блюд с говядиной: id, RU/EN названия, кухня, категория, сложность, тир, subject, детали для проверки ---
CUISINE_RU = {
    'russian': 'русская', 'indian': 'индийская', 'korean': 'корейская',
    'mexican': 'мексиканская', 'italian': 'итальянская', 'japanese': 'японская',
    'chinese': 'китайская', 'thai': 'тайская', 'mediterranean': 'средиземноморская',
    'american': 'американская',
}
DIFF_RU = {'easy': 'лёгкая', 'medium': 'средняя', 'hard': 'сложная'}
CAT_RU = {'meat': 'Мясо', 'soups': 'Супы', 'salads': 'Салаты', 'baking': 'Выпечка'}

DISHES = [
    dict(id='azu-po-tatarski', nameRu='Азу по-татарски', nameEn='Tatar-style beef and potato stew (Azu)',
         cuisine='russian', category='meat', difficulty='medium', tier='free',
         subject='Tatar azu: tender chunks of braised beef with golden fried potato sticks in a deep matte clay pot, thick tomato-onion gravy coating everything, thin slices of pickled cucumber visible in the sauce, fresh dill sprinkled on top, slightly uneven honest home braise',
         check='говядина кусочками, картофель соломкой, солёные огурцы в соусе, глиняный горшок'),
    dict(id='zharkoe-gorshochki', nameRu='Жаркое по-домашнему в горшочках', nameEn='Beef and potato hotpot in ceramic pots (Zharkoe)',
         cuisine='russian', category='meat', difficulty='medium', tier='free',
         subject='Russian zharkoe home hotpot: two rustic ceramic pots filled with soft beef chunks, whole small potatoes and carrot coins under a golden baked dough lid cracked open on one pot, meat juices soaking the vegetables, dill on top',
         check='два горшочка, тесто-крышечка приоткрыта, картофель целиком, говядина'),
    dict(id='shulyum', nameRu='Шулюм казачий', nameEn='Cossack beef shulyum soup',
         cuisine='russian', category='soups', difficulty='easy', tier='free',
         subject='Cossack style shulyum beef soup: rich clear brown broth in a wide enamel bowl, large soft chunks of beef on the bone, halved potatoes, tomato wedges, green bell pepper strips, rough chopped parsley and one garlic clove, chunky one-pot camp style soup, cast iron pot blurred beside',
         check='крепкий бульон, крупные куски говядины на кости, картофель половинками, помидоры и перец'),
    dict(id='kerala-beef-fry', nameRu='Керальская жареная говядина', nameEn='Kerala dry-fried beef (Ularthiyathu)',
         cuisine='indian', category='meat', difficulty='medium', tier='free',
         subject='Kerala style dry fried beef ularthiyathu: dark caramelized beef pieces with crisp fried edges tossed with fresh curry leaves, sliced shallots and toasted coconut slivers, deep rust-brown masala coating, served in a matte steel bowl on a piece of banana leaf',
         check='тёмная пряная говядина, листья карри, кокосовые стружки, стальная миска на банановом листе'),
    dict(id='goan-beef-vindaloo', nameRu='Виндалу из говядины по-гоански', nameEn='Goan beef vindaloo',
         cuisine='indian', category='meat', difficulty='medium', tier='pro',
         subject='Goan beef vindaloo in a dark glazed clay bowl: tender beef chunks in thick deep-red spicy gravy with visible whole dried chillies and mustard seeds, slight oil sheen on the sauce, a plain bowl of white rice beside',
         check='густой красный соус, говядина, цельные чили и горчица, рис рядом'),
    dict(id='kerala-beef-biryani', nameRu='Бирьяни с говядиной', nameEn='Kerala beef biryani',
         cuisine='indian', category='meat', difficulty='hard', tier='pro',
         subject='Kerala beef biryani in a wide shallow copper pot: long-grain basmati rice with saffron-yellow and white grains, dark spiced beef chunks, crisp fried onions, cashews, raisins and mint leaves scattered on top, one scoop taken out showing layered rice, small bowl of raita beside',
         check='рис с шафраном, говядина, жареный лук, орехи и изюм, раита рядом'),
    dict(id='bulgogi', nameRu='Булгоги — маринованная говядина', nameEn='Korean bulgogi beef',
         cuisine='korean', category='meat', difficulty='easy', tier='free',
         subject='Korean bulgogi: thin marinated beef slices with caramelized soy-sugar glaze and wok charred edges, toasted sesame seeds and scallion slivers on top, in a shallow matte black bowl, small dishes of kimchi, white rice and lettuce leaves beside',
         check='тонкие ломтики говядины в глазури, кунжут, кимчи и рис рядом'),
    dict(id='japchae-beef', nameRu='Чапче — стеклянная лапша с говядиной', nameEn='Japchae glass noodles with beef',
         cuisine='korean', category='meat', difficulty='medium', tier='free',
         subject='Korean japchae: glossy translucent glass noodles tossed with thin beef strips, spinach leaves, carrot ribbons and shiitake mushroom slices, toasted sesame seeds, in a wide matte ceramic bowl, metal chopsticks resting on the rim',
         check='стеклянная лапша, говядина, морковь и шпинат и шиитаке, кунжут'),
    dict(id='la-galbi', nameRu='LA-гальби — рёбрышки на гриле', nameEn='LA galbi grilled marinated short ribs',
         cuisine='korean', category='meat', difficulty='medium', tier='free',
         subject='Korean LA galbi: thin bone-in flanken-cut beef short ribs with caramelized soy-sesame marinade, charred grill edges, toasted sesame seeds and scallion greens on top, piled on a matte plate, lettuce leaves and kimchi beside',
         check='рёбрышки на кости в глазури, кунжут, кимчи и листья салата рядом'),
    dict(id='carne-asada', nameRu='Карне асада', nameEn='Carne asada chopped grilled beef',
         cuisine='mexican', category='meat', difficulty='easy', tier='free',
         subject='Carne asada: freshly chopped grilled beef steak with charred crust and juicy medium center piled on a wooden board, charred lime halves, chopped white onion and cilantro, grilled scallions, a stack of warm corn tortillas wrapped in cloth beside',
         check='рубленый стейк с угольными краями, лайм, лук и кинза, тортильи в ткани'),
    dict(id='birria-quesatacos', nameRu='Кесабиррия — тако с консоме', nameEn='Birria quesatacos with consomme',
         cuisine='mexican', category='meat', difficulty='hard', tier='pro',
         subject='Quesabirria tacos: three crispy red-tinted griddled tacos with melted stringy cheese and dark shredded beef filling, one taco half-dipped into a small bowl of bright red-orange birria consomme with fat droplets, chopped onion and cilantro on top, lime wedge',
         check='три хрустящих тако, красное консоме, тянущийся сыр'),
    dict(id='beef-enchiladas', nameRu='Энчилады с говядиной', nameEn='Beef enchiladas',
         cuisine='mexican', category='meat', difficulty='medium', tier='free',
         subject='Beef enchiladas: three rolled corn tortillas on an oval plate covered in red chile sauce with melted shredded cheese, thin beef filling visible at the open ends, sour cream drizzle, shredded lettuce and tomato cubes, slightly uneven home baking look',
         check='три рулетика в красном соусе, сыр, сметана, салат и помидор'),
    dict(id='osso-buco', nameRu='Оссобуко по-милански', nameEn='Osso buco alla milanese',
         cuisine='italian', category='meat', difficulty='hard', tier='pro',
         subject='Osso buco alla milanese: two cross-cut beef shanks with marrow bone in thick tomato vegetable ragout in a wide shallow pan, gremolata of lemon zest and chopped parsley scattered on top, a small portion of saffron risotto beside, sauce slightly reduced and sticky',
         check='голяшка с костью, густое рагу, гремолата, ризотто рядом'),
    dict(id='beef-carpaccio', nameRu='Карпаччо из говядины', nameEn='Beef carpaccio',
         cuisine='italian', category='salads', difficulty='easy', tier='free',
         subject='Beef carpaccio: thin translucent rosettes of raw beef fillet arranged on a flat plate, olive oil drizzle, capers, shaved parmesan flakes and a few arugula leaves, lemon wedge on the side, delicate honest home plating',
         check='тонкие розочки сырой говядины, каперсы, пармезан, руккола, лимон'),
    dict(id='beef-lasagna', nameRu='Лазанья с говядиной', nameEn='Beef lasagna',
         cuisine='italian', category='meat', difficulty='medium', tier='free',
         subject='Beef lasagna: one thick baked square portion with clearly visible layered pasta sheets, red ragu meat sauce and pale bechamel between the layers, golden cheese top with browned spots, one corner piece cut away, basil leaf on top, matte ceramic plate',
         check='слои пасты, рагу и бешамеля, запечённый сыр, срез угла'),
    dict(id='hambagu', nameRu='Хамбагу — японская котлета-стейк', nameEn='Japanese hamburger steak (Hambagu)',
         cuisine='japanese', category='meat', difficulty='easy', tier='free',
         subject='Japanese hambagu hamburger steak: one thick hand-formed beef patty with slightly cracked browned crust and glossy demi-glace sauce pooling around it, shredded cabbage, cherry tomato and a bowl of white rice beside, spoon mark in the sauce',
         check='толстая котлета с треснувшей корочкой, соус демиглас, капуста и рис'),
    dict(id='nikujaga', nameRu='Никудзяга — говядина с картофелем', nameEn='Nikujaga beef and potato simmer',
         cuisine='japanese', category='meat', difficulty='medium', tier='free',
         subject='Japanese nikujaga home simmered dish: thin sliced beef and whole small potatoes in sweet soy dashi broth in a small donabe clay pot, translucent onion wedges, glossy konnyaku noodles, snow peas on top, honest everyday family food look',
         check='картофель в соево-даши бульоне, тонкая говядина, донабэ, снежный горошек'),
    dict(id='kare-raisu', nameRu='Карэ райсу — японское карри', nameEn='Japanese beef curry rice (Kare raisu)',
         cuisine='japanese', category='meat', difficulty='easy', tier='free',
         subject='Japanese beef curry rice: thick glossy brown curry sauce poured over white rice on one side of a divided plate, tender beef chunks, carrot and potato in the curry, bright red fukujinzuke pickles beside, sauce pooling to the rice edge',
         check='густое коричневое карри, рис, красные фукудзиндзукэ, морковь и картофель в соусе'),
    dict(id='beef-lo-mein', nameRu='Ло мейн с говядиной', nameEn='Beef lo mein',
         cuisine='chinese', category='meat', difficulty='medium', tier='free',
         subject='Beef lo mein: thick wheat noodles tossed with beef strips, bean sprouts, scallion segments and dark soy glaze in a white ceramic bowl, chopsticks lifting a few noodle strands, slight wok char on the noodles, sesame seeds scattered',
         check='пшеничная лапша, говядина, ростки фасоли, палочки поднимают лапшу'),
    dict(id='scallion-beef-stirfry', nameRu='Говядина с зелёным луком (цун бао)', nameEn='Stir-fried beef with scallions (Cong bao niu rou)',
         cuisine='chinese', category='meat', difficulty='easy', tier='free',
         subject='Chinese stir-fried beef with scallions cong bao niu rou: wok charred beef slices with lots of thick green scallion segments in glossy light soy sauce, dried red chili pieces, on a round white plate, faint oil sheen, chopsticks beside',
         check='много зелёного лука, говядина с обугленными краями, круглый белый сервиз'),
    dict(id='hongshao-beef', nameRu='Хуншао — краснотушёная говядина', nameEn='Red-braised beef (Hongshao niu rou)',
         cuisine='chinese', category='meat', difficulty='medium', tier='pro',
         subject='Chinese red-braised hongshao beef: large glossy mahogany-brown beef chunks with white daikon radish chunks in a dark clay pot, star anise and scallion knots on top, sticky reduced sauce coating the meat, deep caramel color',
         check='тёмно-янтарная говядина, дайкон, бадьян, глиняный горшок'),
    dict(id='nuea-nam-tok', nameRu='Нуа нам ток — салат «водопад»', nameEn='Thai waterfall beef salad (Nuea nam tok)',
         cuisine='thai', category='salads', difficulty='medium', tier='free',
         subject='Thai nuea nam tok grilled beef salad: warm sliced grilled beef with charred edges tossed with sliced shallots, fresh mint leaves, toasted rice powder and dried chili flakes in a wide ceramic plate, lime wedge, meat juices pooling slightly at the bottom',
         check='жареная говядина ломтиками, мята, шалот, рисовая пудра, лайм'),
    dict(id='panang-beef-curry', nameRu='Пананг карри с говядиной', nameEn='Panang beef curry',
         cuisine='thai', category='meat', difficulty='medium', tier='pro',
         subject='Panang beef curry: thick creamy orange-red coconut curry with thin beef slices in a shallow glazed bowl, shredded kaffir lime leaves and sliced red chili on top, slight coconut oil sheen, bowl of jasmine rice beside',
         check='густой кремовый карри, листья каффир-лайма, рис жасмин'),
    dict(id='stifado-beef', nameRu='Стифадо — греческая говядина с луком', nameEn='Greek beef stifado',
         cuisine='mediterranean', category='meat', difficulty='medium', tier='pro',
         subject='Greek beef stifado: many small pearl onions and beef chunks in thick dark tomato-cinnamon sauce with red wine tint in a rustic clay casserole, bay leaf on top, sauce clinging to the onions, a slice of crusty bread beside',
         check='мелкий лук-севок, говядина, тёмный соус с корицей, хлеб'),
    dict(id='beef-shawarma', nameRu='Шаурма с говядиной', nameEn='Beef shawarma wrap',
         cuisine='mediterranean', category='meat', difficulty='easy', tier='free',
         subject='Beef shawarma wrap cut in half: thin charred beef slices with pink pickled turnip cubes, tomato, parsley and garlic sauce inside soft flatbread, partly wrapped in paper, filling packed unevenly, pickles and chili sauce in small bowls beside',
         check='разрез пополам, тонкая говядина, маринованная репа/огурцы, чесночный соус'),
    dict(id='izmir-kofta', nameRu='Измир кёфте в томатном соусе', nameEn='Izmir-style beef kofte in tomato sauce',
         cuisine='mediterranean', category='meat', difficulty='easy', tier='free',
         subject='Izmir style beef kofte: oval hand-formed meatballs with browned edges baked in tomato sauce with sliced green peppers in a shallow clay dish, one meatball cut open showing juicy fibrous interior, rice pilaf beside, oregano sprinkle',
         check='овальные тефтели, томатный соус, зелёный перец, разрез тефтели, плов'),
    dict(id='bbq-beef-brisket', nameRu='BBQ брискет', nameEn='Smoked BBQ beef brisket',
         cuisine='american', category='meat', difficulty='hard', tier='pro',
         subject='Smoked barbecue beef brisket: thick sliced brisket with dark seasoned bark and visible pink smoke ring, juices pooling on butcher paper, pickle slices and raw onion rings beside, a slice of soft white bread, rough backyard barbecue feel',
         check='розовая дымная полоса, тёмная корка, соки на бумаге, огурцы и лук'),
    dict(id='french-dip-sandwich', nameRu='Франч дип — сэндвич с ростбифом', nameEn='French dip sandwich',
         cuisine='american', category='meat', difficulty='medium', tier='free',
         subject='French dip sandwich: a crusty baguette roll filled with thin slices of roast beef and melted swiss cheese, cut in half standing up, a small cup of dark beef au jus broth beside for dipping, tiny bowl of horseradish, simple diner style plate',
         check='ростбиф в булке, чашка аю для макания, плавленый сыр'),
    dict(id='braised-beef-short-ribs', nameRu='Рёбрышки, томлёные в красном вине', nameEn='Red-wine braised beef short ribs',
         cuisine='american', category='meat', difficulty='hard', tier='pro',
         subject='Braised beef short ribs: two large bone-in ribs with meat pulling back from the bone, glossy dark red-wine sauce, creamy mashed potatoes and glazed carrots beside in a wide shallow bowl, thyme sprig, sauce slightly pooled',
         check='рёбра с костью, тёмный винный соус, пюре и глазированная морковь'),
    dict(id='beef-quesadilla', nameRu='Кесадилья с говядиной', nameEn='Beef quesadilla',
         cuisine='mexican', category='meat', difficulty='easy', tier='free',
         subject='Beef quesadilla: one large flour tortilla cut into wedges with golden crispy toasted spots, melted cheese stretching between the layers with seasoned ground beef, small bowls of salsa and guacamole beside',
         check='треугольники тортильи, тянущийся сыр, фарш, сальса и гуакамоле'),
]

assert len(DISHES) == 30, f'нужно 30 блюд, есть {len(DISHES)}'
ids = [d['id'] for d in DISHES]
assert len(set(ids)) == 30, 'дубли id'

# --- манифест партии (структура как у W01: 2026-12-winter-home) ---
os.makedirs(os.path.dirname(OUT_MANIFEST), exist_ok=True)
manifest = {
    'batch': '2026-12-beef',
    'titleRu': 'Партия B01 «Говядина × 30: кухни мира и домашняя классика»',
    'dishes': [
        {
            'id': d['id'], 'nameRu': d['nameRu'], 'nameEn': d['nameEn'],
            'cuisine': d['cuisine'], 'category': d['category'],
            'difficulty': d['difficulty'], 'tier': d['tier'],
            'subject': d['subject'],
        }
        for d in DISHES
    ],
}
with open(OUT_MANIFEST, 'w', encoding='utf-8') as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)

# --- md для владельца ---
by_cuisine = {}
for d in DISHES:
    by_cuisine.setdefault(CUISINE_RU[d['cuisine']], []).append(d)

lines = []
lines.append('# СканРецепт — 30 блюд с говядиной: промпты для фото\n')
diff_count = {k: sum(1 for d in DISHES if d['difficulty'] == k) for k in ('easy', 'medium', 'hard')}
tier_count = {k: sum(1 for d in DISHES if d['tier'] == k) for k in ('free', 'pro')}
lines.append(f"**Блюд: 30** · 10 кухонь · сложность: {diff_count['easy']} лёгких / {diff_count['medium']} средних / {diff_count['hard']} сложных · тир: {tier_count['free']} free / {tier_count['pro']} pro · сгенерировано 2026-12-06 · стиль v7 (тот же, что у фотоконвейера сайта)\n")
lines.append('## Зачем эта партия\n')
lines.append('Пришёл фидбек «мало блюд с говядиной». Сейчас в каталоге **25 блюд с говядиной** — после партии их станет **55**. Заодно добиваем кухни, где говядины почти нет: индийская (0), корейская (0), мексиканская (1), итальянская (1), японская (1).\n')
lines.append('## Как пользоваться (Gemini / Nano Banana)\n')
lines.append('1. Копируй промпт **целиком** — фирменный стиль сайта уже вшит внутрь, менять ничего не нужно.')
lines.append('2. Формат кадра: **квадрат 1:1** (1024×1024 или выше) — как у всех карточек сайта.')
lines.append('3. Сохрани результат как `public/dishes/<id>.jpg` — id указан у каждого промпта. Имя файла менять нельзя.')
lines.append('4. Не добавляй на фото текст, логотипы и водяные знаки — фото-критик помечает такое браком.')
lines.append('5. Присылай фото **пачками по 10–15** — я проверю критиком, напишу рецепты (ингредиенты, шаги, КБЖУ, время и сложность), пересоберу манифест и задеплою оба зеркала.')
lines.append('6. Если какое-то фото вышло «нейронным» (пластиковый глянец, идеальные повторяющиеся куски) — просто перегенерируй ещё раз; критик отсортирует.\n')
lines.append('## Сводка по кухням\n')
lines.append('| Кухня | Блюд |')
lines.append('|---|---|')
for c, ds in sorted(by_cuisine.items(), key=lambda kv: -len(kv[1])):
    lines.append(f'| {c} | {len(ds)} |')
lines.append('')
lines.append('---\n')

for i, d in enumerate(DISHES, 1):
    lines.append(f"### {i}. `{d['id']}` — {d['nameRu']}")
    lines.append('')
    lines.append(f"*Кухня: {CUISINE_RU[d['cuisine']]} · Категория: {CAT_RU[d['category']]} · "
                 f"Сложность: {DIFF_RU[d['difficulty']]} · Тир: {d['tier']} · "
                 f"файл: `public/dishes/{d['id']}.jpg`*")
    lines.append('')
    lines.append('```text')
    lines.append(prompt_for(d['id'], d['subject']))
    lines.append('```')
    lines.append('')
    lines.append(f"*Узнаваемые детали для проверки:* {d['check']}.")
    lines.append('')

with open(OUT_MD, 'w', encoding='utf-8') as f:
    f.write('\n'.join(lines))

print(f'готово: {OUT_MD}')
print(f'готово: {OUT_MANIFEST}')
print('блюд:', len(DISHES))
print('кухни:', {c: len(v) for c, v in sorted(by_cuisine.items(), key=lambda kv: -len(kv[1]))})
print('сложность:', {k: sum(1 for d in DISHES if d["difficulty"] == k) for k in ('easy', 'medium', 'hard')})
print('тир:', {k: sum(1 for d in DISHES if d["tier"] == k) for k in ('free', 'pro')})
