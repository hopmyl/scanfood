"""Измерение геометрии оригинального логотипа по цветовым маскам.

Находит компоненты (BFS) тёмно-синего и оранжевого, печатает bbox каждого,
чтобы перерисовка в SVG совпала с оригиналом по координатам.
"""
from PIL import Image
from collections import deque

im = Image.open('/home/z/my-project/upload/pasted_image_1796302740765.png').convert('RGB')
w, h = im.size
px = im.load()

NAVY, ORANGE = [], []
for y in range(h):
    for x in range(w):
        r, g, b = px[x, y]
        if b - r > 25 and b > 70 and r < 110 and g < 110:
            NAVY.append((x, y))
        elif r > 150 and r - b > 70 and g > 60 and g < 170:
            ORANGE.append((x, y))

navy = set(NAVY)
orange = set(ORANGE)


def components(points, min_px=4):
    pts = set(points)
    seen = set()
    comps = []
    for p in points:
        if p in seen:
            continue
        q = deque([p])
        seen.add(p)
        comp = []
        while q:
            cx, cy = q.popleft()
            comp.append((cx, cy))
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    n = (cx + dx, cy + dy)
                    if n in pts and n not in seen:
                        seen.add(n)
                        q.append(n)
        if len(comp) >= min_px:
            xs = [c[0] for c in comp]
            ys = [c[1] for c in comp]
            comps.append((min(xs), min(ys), max(xs), max(ys), len(comp)))
    return sorted(comps, key=lambda c: -c[4])


print('=== NAVY ===')
for c in components(NAVY):
    x0, y0, x1, y1, n = c
    print(f'bbox=({x0},{y0})-({x1},{y1}) w={x1-x0+1} h={y1-y0+1} px={n}')

print('=== ORANGE ===')
for c in components(ORANGE):
    x0, y0, x1, y1, n = c
    print(f'bbox=({x0},{y0})-({x1},{y1}) w={x1-x0+1} h={y1-y0+1} px={n}')
