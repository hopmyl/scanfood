# СканРецепт — 10 фото для новых блюд (без нейрослопа)

Партия после #6: 8 gap-блюд + 2 супа из очереди без фото.  
Кадр: **квадрат 1:1** (1024×1024+). Файл: `public/dishes/<id>.jpg`. Без текста и водяных знаков.

Промпты — короткие брифы как у фотографа: что на тарелке, свет, стол, одна узнаваемая деталь. Без «cozy rustic / 50mm / hyperrealistic / CGI».

Как гнать в Gemini: копируй блок `text` целиком → сохрани jpg с id → кинь на проверку → после ок вливаем и деплоим `.ru`.

---

### 1. `pumpkin-cream-soup` — Тыквенный крем-суп

```text
Creamy pumpkin soup in a wide ceramic bowl: thick orange puree with a rough cream swirl and a few toasted pumpkin seeds, one seed fallen on the table. Soft daylight from a side window, light wooden table, linen napkin nearby. Homemade look — slightly uneven swirl, matte surface of the soup, no gloss polish. Square crop, food only, no text.
```

*Проверка:* оранжевый крем, завиток сливок, тыквенные семечки.

### 2. `tomato-basil-soup` — Томатный суп с базиликом

```text
Tomato basil soup in a white bowl: deep red puree with torn fresh basil leaves on top and a thin thread of olive oil. Crusty bread piece on the side. Soft window light, wooden table, quiet background. Honest homemade soup — not shiny, not studio-perfect. Square photo, no text or logos.
```

*Проверка:* красный томатный суп, свежий базилик, кусок хлеба сбоку.

### 3. `broccoli-cheese-soup` — Суп из брокколи с сыром

```text
Broccoli cheese soup in a deep bowl: thick pale-green soup with visible broccoli florets and melted cheddar strands, a few florets poking above the surface. Soft daylight, wooden table, spoon resting beside the bowl. Homestyle lunch — matte cheese, irregular florets, nothing plastic. Square crop, no captions.
```

*Проверка:* густой сырный суп, соцветия брокколи, нитки сыра.

### 4. `pea-soup-smoked` — Гороховый суп с копчёностями

```text
Thick yellow pea soup with smoked pork: cloudy yellow broth, soft pea mash, cubes of smoked meat, onion bits, two homemade croutons on top. Served in an enamel or plain ceramic bowl on a wooden table under soft window light. Russian home kitchen feel — hearty, slightly messy, matte textures. Square photo, no text.
```

*Проверка:* жёлтый гороховый суп, копчёное мясо, гренки.

### 5. `fish-soup-tomato` — Рыбный суп в томатном бульоне

```text
Fish soup in tomato broth: wide bowl with reddish tomato broth, white fish chunks, potato cubes, sweet pepper strips, chopped parsley, lemon wedge on the rim. Soft side daylight on a wooden table. Mediterranean home cook look — clear chunks, no plastic shine. Square crop, food only.
```

*Проверка:* томатный бульон, белая рыба кусками, лимон на краю.

### 6. `buckwheat-porridge-milk` — Гречневая каша на молоке

```text
Buckwheat porridge with milk in a deep breakfast bowl: brown buckwheat grains in warm milk, a melting butter cube on top, light steam hint. Soft morning window light, wooden table, teaspoon beside. Ordinary Russian breakfast — grains visible, butter not glossy. Square photo, no text.
```

*Проверка:* гречка в молоке, кусочек масла сверху.

### 7. `syrniki-banana` — Сырники с бананом

```text
Banana syrniki on a plate: three golden cottage-cheese pancakes with uneven browned edges, banana slices on two of them, a spoon of sour cream and a few crumbs of cottage cheese on the plate. Soft window light, wooden table. Homemade Russian breakfast — irregular shapes, matte sour cream. Square crop, no text.
```

*Проверка:* 3 сырника, банан, сметана, неровная корочка.

### 8. `baked-cod-lemon` — Треска запечённая с лимоном

```text
Baked cod with lemon: white fish fillet on a ceramic plate, thin lemon slices and dill on top, light olive oil sheen (not mirror gloss), roasted edges slightly browned. Soft daylight, wooden table, fork beside. Simple home oven dish. Square photo, no captions.
```

*Проверка:* филе трески, ломтики лимона, укроп.

### 9. `tortilla-soup` — Тортилья-суп

```text
Mexican tortilla soup in a deep bowl: tomato-chili broth, shredded chicken, crispy tortilla strips standing up, avocado cubes, cilantro, crumbled white cheese. Soft window light on a wooden table. Home kitchen plate — crunchy strips, uneven garnish, matte broth. Square crop, no text.
```

*Проверка:* полоски тортильи, авокадо, курица, кинза.

### 10. `minestrone` — Минестроне

```text
Italian minestrone in a wide bowl: chunky vegetable soup with beans, zucchini coins, carrot cubes, tomato broth, small pasta, grated parmesan on top, basil leaf. Soft daylight, wooden table, spoon nearby. Honest homemade soup — mixed veg sizes, matte broth. Square photo, no logos or text.
```

*Проверка:* овощной суп с фасолью/пастой, пармезан сверху.

---

## После генерации

1. Имена файлов строго по id выше.
2. Скинь пачку на проверку (критик / глаз).
3. Ок → коммит в `public/dishes/` → деплой `.ru` (тот же PowerShell, что всегда).
