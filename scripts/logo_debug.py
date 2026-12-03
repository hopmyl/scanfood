"""Диагностика: что вернул potracer и что попало в SVG."""
import numpy as np
import potrace
import cairosvg
from PIL import Image

SRC = '/home/z/my-project/upload/1796303165028.jpg'
im = Image.open(SRC).convert('RGB').resize((1024, 1024), Image.LANCZOS)
a = np.asarray(im).astype(int)
r, g, b = a[..., 0], a[..., 1], a[..., 2]

navy_m = (b - r > 22) & (b > 60) & (r < 125) & (g < 125)
orange_m = (r > 140) & (r - b > 60) & (g > 40) & (g < 185)

print('углы JPG:', a[5, 5], a[5, -5], a[-5, 5], a[-5, -5])
print('центр шляпы (белый?):', a[380, 512])
print('полоса штрих-кода y=800:', a[800, 300], a[800, 512])

bmp = potrace.Bitmap(navy_m)
plist = bmp.trace(turdsize=12, alphamax=1.0, opttolerance=0.3)
curves = list(plist)
print('navy: curves =', len(curves))
c0 = curves[0]
sp = c0.start_point
print('start_point type:', type(sp), 'val:', sp)
seg0 = next(iter(c0))
print('seg0 is_corner:', seg0.is_corner)
pts = []
for seg in c0:
    if seg.is_corner:
        pts += [seg.c, seg.end_point]
    else:
        pts += [seg.c1, seg.c2, seg.end_point]
xs = [p.x for p in pts]
ys = [p.y for p in pts]
print('navy curve0 bbox:', min(xs), min(ys), max(xs), max(ys))

bmp2 = potrace.Bitmap(orange_m)
plist2 = bmp2.trace(turdsize=12, alphamax=1.0, opttolerance=0.3)
curves2 = list(plist2)
print('orange: curves =', len(curves2))
pts2 = []
for seg in curves2[0]:
    if seg.is_corner:
        pts2 += [seg.c, seg.end_point]
    else:
        pts2 += [seg.c1, seg.c2, seg.end_point]
xs2 = [p.x for p in pts2]
ys2 = [p.y for p in pts2]
print('orange curve0 bbox:', min(xs2), min(ys2), max(xs2), max(ys2))

# изолированные рендеры
for name, plist_, fill in (('navy', plist, '#1B3858'), ('orange', plist2, '#D26040')):
    d = []
    for curve in plist_:
        s = curve.start_point
        d.append(f'M{s.x:.1f},{s.y:.1f}')
        for seg in curve:
            if seg.is_corner:
                d.append(f'L{seg.c.x:.1f},{seg.c.y:.1f}L{seg.end_point.x:.1f},{seg.end_point.y:.1f}')
            else:
                d.append(f'C{seg.c1.x:.1f},{seg.c1.y:.1f} {seg.c2.x:.1f},{seg.c2.y:.1f} {seg.end_point.x:.1f},{seg.end_point.y:.1f}')
        d.append('Z')
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">'
           f'<rect width="1024" height="1024" fill="#fff"/><path d="{" ".join(d)}" fill="{fill}"/></svg>')
    cairosvg.svg2png(bytestring=svg.encode(), write_to=f'/tmp/iso_{name}.png',
                     output_width=400, output_height=400)
    img = Image.open(f'/tmp/iso_{name}.png').convert('RGB')
    arr = np.asarray(img)
    dark = (arr.sum(axis=2) < 400).sum()
    print(f'{name}: dark px on 400px render = {dark}')
