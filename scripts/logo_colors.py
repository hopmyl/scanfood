"""Извлекает точные цвета из исходного логотипа для перерисовки в SVG."""
from PIL import Image
from collections import Counter

im = Image.open('/home/z/my-project/upload/pasted_image_1796302740765.png').convert('RGBA')
w, h = im.size
print('size:', im.size)

# Топ-цвета с квантованием по 8
px = im.load()
cnt = Counter()
for y in range(0, h, 2):
    for x in range(0, w, 2):
        r, g, b, a = px[x, y]
        cnt[(r // 8 * 8, g // 8 * 8, b // 8 * 8, a)] += 1

for (r, g, b, a), n in cnt.most_common(12):
    print(f'#{r:02X}{g:02X}{b:02X} a={a} x{n}')

# Проверка прозрачности углов (фон прозрачный или залит?)
for pt in [(2, 2), (w - 3, 2), (2, h - 3), (w - 3, h - 3)]:
    print('corner', pt, px[pt])
