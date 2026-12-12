# Коллаж 10 gap-блюд → нарезка на jpg

Один промпт в веб-Gemini → одно большое фото → нарежем на 10 квадратов `public/dishes/<id>.jpg`.

## Как кидать

1. Вставь промпт **целиком** (блок ниже).
2. Попроси максимальный размер / высокое разрешение (если есть ползунок — max).
3. Скачай PNG/JPG как есть.
4. Кинь файл сюда или в `upload/` — нарежу по сетке **2 ряда × 5 столбцов**, слева направо, сверху вниз.

Порядок ячеек (обязательно такой):

| 1 | 2 | 3 | 4 | 5 |
| 6 | 7 | 8 | 9 | 10 |

1. `pumpkin-cream-soup` — тыквенный крем-суп  
2. `tomato-basil-soup` — томатный с базиликом  
3. `broccoli-cheese-soup` — брокколи с сыром  
4. `pea-soup-smoked` — гороховый с копчёностями  
5. `fish-soup-tomato` — рыбный в томатном бульоне  
6. `buckwheat-porridge-milk` — гречка на молоке  
7. `syrniki-banana` — сырники с бананом  
8. `baked-cod-lemon` — треска с лимоном  
9. `tortilla-soup` — тортилья-суп  
10. `minestrone` — минестроне  

Если качество ячеек слабое — лучше **два коллажа 1×5 или 2×3** (промпты внизу).

---

## Промпт: один коллаж 2×5 (все 10)

```text
Create one single high-resolution photo collage, exactly a 2-row by 5-column grid (10 equal square cells). No gaps between cells, no borders, no white margins, no frames, no captions, no numbers, no text, no watermarks, no logos.

Each cell is a separate realistic homemade food photo, soft window daylight, wooden table, matte textures, no plastic gloss, no CGI look. Same lighting mood across the whole collage. Very sharp detail inside every cell. Maximum resolution.

Row 1, left to right:
1) Creamy orange pumpkin soup in a ceramic bowl, cream swirl, toasted pumpkin seeds.
2) Bright red tomato basil soup in a white bowl, torn basil, thin olive oil thread, bread piece beside.
3) Pale-green broccoli cheese soup, visible florets, melted cheddar strands, spoon beside.
4) Thick yellow pea soup with smoked pork cubes and homemade croutons.
5) Tomato fish soup: white fish chunks, potato, pepper strips, parsley, lemon wedge on the rim.

Row 2, left to right:
6) Buckwheat porridge with milk, melting butter cube on top, teaspoon beside.
7) Three golden banana syrniki with uneven browned edges, banana slices, sour cream spoon.
8) Baked cod fillet with thin lemon slices and dill on a ceramic plate.
9) Mexican tortilla soup: chili-tomato broth, shredded chicken, crispy tortilla strips, avocado, cilantro, crumbled white cheese.
10) Italian minestrone: chunky veg soup with beans, zucchini, carrot, small pasta, grated parmesan, basil.

Strict layout: exactly 2 rows, exactly 5 columns, equal squares, edge-to-edge, no empty cells, no overlapping.
```

---

## Запас: два коллажа по 5 (лучше качество)

### A — супы (верхний ряд целиком)

```text
One high-resolution photo collage, exactly 1 row × 5 equal square cells, edge-to-edge, no gaps, no borders, no text, no watermarks. Soft window light, wooden table, homemade matte food photos. Left to right: (1) creamy pumpkin soup with cream swirl and pumpkin seeds (2) tomato basil soup with basil and bread (3) broccoli cheese soup with cheddar strands (4) yellow pea soup with smoked meat and croutons (5) tomato fish soup with white fish, lemon on rim. Maximum resolution, sharp detail in every cell.
```

### B — завтрак/рыба/ещё супы

```text
One high-resolution photo collage, exactly 1 row × 5 equal square cells, edge-to-edge, no gaps, no borders, no text, no watermarks. Soft window light, wooden table, homemade matte food photos. Left to right: (1) buckwheat porridge with milk and butter (2) three banana syrniki with sour cream (3) baked cod with lemon and dill (4) tortilla soup with tortilla strips and avocado (5) minestrone with beans, pasta, parmesan. Maximum resolution, sharp detail in every cell.
```
