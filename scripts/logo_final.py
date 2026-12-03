"""Финальная векторизация логотипа СканРецепт (jpg 2048) + набор ассетов.

potracer 0.0.4 трактует нулевые пиксели как передний план — подаём инвертированные
маски; ориентацию Y проверяем автодетектом и при необходимости отражаем.
"""
import os

import numpy as np
import potrace
import cairosvg
from PIL import Image, ImageDraw, ImageFont

SRC = '/home/z/my-project/upload/1796303165028.jpg'
OUT = '/home/z/my-project/download/logo/final'
NAVY = '#1B3858'
ORANGE = '#D26040'
BG = '#F5F5F7'
SIZE = 1024

os.makedirs(OUT, exist_ok=True)
im = Image.open(SRC).convert('RGB').resize((SIZE, SIZE), Image.LANCZOS)
a = np.asarray(im).astype(int)
r, g, b = a[..., 0], a[..., 1], a[..., 2]

navy_m = (b - r > 22) & (b > 60) & (r < 125) & (g < 125)
orange_m = (r > 140) & (r - b > 60) & (g > 40) & (g < 185)
print('navy px:', navy_m.sum(), 'orange px:', orange_m.sum())


def trace_paths(mask):
    """Трассирует маску. potracer: передний план = нули -> подаём инверсию."""
    bmp = potrace.Bitmap(~mask)
    return list(bmp.trace(turdsize=12, alphamax=1.0, opttolerance=0.3))


def all_points(plist):
    pts = []
    for curve in plist:
        pts.append(curve.start_point)
        for seg in curve:
            if seg.is_corner:
                pts += [seg.c, seg.end_point]
            else:
                pts += [seg.c1, seg.c2, seg.end_point]
    return pts


def detect_flip(plist, mask):
    ys_mask = np.where(mask.any(axis=1))[0]
    top_mask = ys_mask.min()
    pts = all_points(plist)
    y_min = min(p.y for p in pts)
    y_max = max(p.y for p in pts)
    # если трассировка зеркалит по Y, минимум окажется снизу
    direct = abs(y_min - top_mask)
    flipped = abs(y_min - (SIZE - top_mask))
    need = flipped < direct
    print(f'flip: y_min_trace={y_min:.0f} top_mask={top_mask} -> flip={need}')
    return need


def path_d(plist, flip):
    y = (lambda v: SIZE - v) if flip else (lambda v: v)
    d = []
    for curve in plist:
        s = curve.start_point
        d.append(f'M{s.x:.1f},{y(s.y):.1f}')
        for seg in curve:
            if seg.is_corner:
                d.append(f'L{seg.c.x:.1f},{y(seg.c.y):.1f}L{seg.end_point.x:.1f},{y(seg.end_point.y):.1f}')
            else:
                d.append(f'C{seg.c1.x:.1f},{y(seg.c1.y):.1f} {seg.c2.x:.1f},{y(seg.c2.y):.1f} '
                         f'{seg.end_point.x:.1f},{y(seg.end_point.y):.1f}')
        d.append('Z')
    return ' '.join(d)


pl_navy = trace_paths(navy_m)
pl_orange = trace_paths(orange_m)
print('curves:', len(pl_navy), len(pl_orange))

flip_navy = detect_flip(pl_navy, navy_m)
flip_orange = detect_flip(pl_orange, orange_m)
d_navy = path_d(pl_navy, flip_navy)
d_orange = path_d(pl_orange, flip_orange)

# --- внешняя кривая шляпы -> белая заливка под синим контуром ---
hat_curves = []
for curve in pl_navy:
    pts = [curve.start_point]
    for seg in curve:
        if seg.is_corner:
            pts += [seg.c, seg.end_point]
        else:
            pts += [seg.c1, seg.c2, seg.end_point]
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    bx0, bx1, by0, by1 = min(xs), max(xs), min(ys), max(ys)
    if bx0 > 180 and bx1 < 850 and by0 > 180 and by1 < 680:  # зона шляпы, без уголков
        hat_curves.append(((bx1 - bx0) * (by1 - by0), curve))
hat_curves.sort(key=lambda t: -t[0])
d_hat_outer = path_d([hat_curves[0][1]], flip_navy)
print('hat outer curve area:', hat_curves[0][0])

svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {SIZE} {SIZE}">'
       f'<path d="{d_hat_outer}" fill="#FFFFFF" fill-rule="evenodd"/>'
       f'<path d="{d_navy}" fill="{NAVY}"/>'
       f'<path d="{d_orange}" fill="{ORANGE}"/></svg>')
open(f'{OUT}/scanrecipe-logo.svg', 'w').write(svg)
print('svg bytes:', len(svg))

# --- bbox шляпы без уголков (для упрощённого фавикона) ---
mask_noc = navy_m.copy()
k = int(SIZE * 340 / 1024) if False else 340
mask_noc[:340, :340] = False
mask_noc[:340, -340:] = False
mask_noc[-340:, :340] = False
ys2, xs2 = np.where(mask_noc)
x0, x1, y0, y1 = xs2.min(), xs2.max(), ys2.min(), ys2.max()
pad = int((x1 - x0) * 0.05)
vb = f'{x0 - pad} {y0 - pad} {x1 - x0 + 2 * pad} {y1 - y0 + 2 * pad}'
print('hat bbox:', x0, y0, x1, y1, 'viewBox:', vb)
svg_hat = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}">'
           f'<path d="{d_navy}" fill="{NAVY}"/>'
           f'<path d="{d_orange}" fill="{ORANGE}"/></svg>')
open(f'{OUT}/scanrecipe-logo-hat.svg', 'w').write(svg_hat)


def render(svg_str, size, out, bg=None):
    kw = {'output_width': size, 'output_height': size}
    if bg:
        kw['background_color'] = bg
    cairosvg.svg2png(bytestring=svg_str.encode(), write_to=out, **kw)


# фавиконы: основная серия — «шляпа» (на 16-32px три уголка сливаются в шум)
for s in (16, 32, 48):
    render(svg_hat, s, f'{OUT}/favicon-{s}.png', bg=BG)
render(svg, 32, f'{OUT}/favicon-full-32.png', bg=BG)
render(svg, 180, f'{OUT}/apple-touch-icon-180.png', bg=BG)
render(svg, 192, f'{OUT}/icon-192.png', bg=BG)
render(svg, 512, f'{OUT}/icon-512.png', bg=BG)
render(svg, 1024, f'{OUT}/avatar-1024.png', bg=BG)
render(svg, 1024, f'{OUT}/logo-transparent-1024.png')
render(svg_hat, 512, f'{OUT}/logo-hat-512.png')

# --- лого с надписью «СканРецепт» ---
icon = Image.open(f'{OUT}/logo-transparent-1024.png').convert('RGBA')
LOCK_W, LOCK_H = 2048, 640
lock = Image.new('RGBA', (LOCK_W, LOCK_H), (0, 0, 0, 0))
side = 560
icon_r = icon.resize((side, side), Image.LANCZOS)
lock.paste(icon_r, (30, 40), icon_r)
draw = ImageDraw.Draw(lock)
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 190)
tx = 30 + side + 70
bbox = draw.textbbox((tx, 0), 'СканРецепт', font=font)
draw.text((tx, (LOCK_H - (bbox[3] - bbox[1])) // 2 - bbox[1]), 'СканРецепт', font=font, fill=NAVY)
lock.crop((0, 0, min(LOCK_W, bbox[2] + 40), LOCK_H)).save(f'{OUT}/lockup-2048.png')

# --- OG-картинка 1200x630 (превью ссылок в мессенджерах и соцсетях) ---
og = Image.new('RGBA', (1200, 630), (245, 245, 247, 255))
lk_src = Image.open(f'{OUT}/lockup-2048.png')
scale = 1000 / lk_src.width
lk = lk_src.resize((1000, int(lk_src.height * scale)), Image.LANCZOS)
og.paste(lk, ((1200 - lk.width) // 2, (630 - lk.height) // 2), lk)
og.convert('RGB').save(f'{OUT}/og-default-1200x630.png')

# --- контрольный лист ---
orig = Image.open(SRC).resize((900, 900), Image.LANCZOS).convert('RGB')
vec = Image.open(f'{OUT}/logo-transparent-1024.png').convert('RGB').resize((900, 900), Image.LANCZOS)
f32 = Image.open(f'{OUT}/favicon-32.png').resize((128, 128), Image.NEAREST).convert('RGB')
f16 = Image.open(f'{OUT}/favicon-16.png').resize((128, 128), Image.NEAREST).convert('RGB')
ffull = Image.open(f'{OUT}/favicon-full-32.png').resize((128, 128), Image.NEAREST).convert('RGB')
lk = Image.open(f'{OUT}/lockup-2048.png')
lk.thumbnail((900, 300))
lk_bg = Image.new('RGB', lk.size, '#FFFFFF')
lk_bg.paste(lk, (0, 0), lk)

sheet = Image.new('RGB', (1840, 1300), '#FFFFFF')
sheet.paste(orig, (10, 10))
sheet.paste(vec, (930, 10))
sheet.paste(f32, (120, 960))
sheet.paste(f16, (300, 960))
sheet.paste(ffull, (480, 960))
sheet.paste(lk_bg, (930, 970))
sheet.save(f'{OUT}/_compare_final.png')
print('done')
