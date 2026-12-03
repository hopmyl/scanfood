"""Перерисовка логотипа СканРецепт в SVG по измеренной геометрии оригинала.

Контур шляпы трассируется радиальными лучами (силуэт звездообразен),
упрощается Дугласом-Пекером и сглаживается алгоритмом Чайкина.
Штрих-код, уголки и акценты — точные координаты из logo_measure.
"""
from PIL import Image
from collections import deque
import math

im = Image.open('/home/z/my-project/upload/pasted_image_1796302740765.png').convert('RGB')
W, H = im.size
px = im.load()

NAVY = '#1B3858'
ORANGE = '#D26040'
BG = '#F5F5F7'

navy_px = set()
orange_px = set()
for y in range(H):
    for x in range(W):
        r, g, b = px[x, y]
        if b - r > 25 and b > 70 and r < 110 and g < 110:
            navy_px.add((x, y))
        elif r > 150 and r - b > 70 and 60 < g < 170:
            orange_px.add((x, y))

# --- шляпа: компонент с bbox (42,48)-(164,131) ---
hat = {p for p in navy_px if 40 <= p[0] <= 166 and 44 <= p[1] <= 133}

# --- диагностический профиль строк ---
print('строки шляпы (y: xmin-xmax, count):')
for y in range(46, 134, 4):
    xs = sorted(x for x, yy in hat if yy == y)
    if xs:
        print(f'  y={y}: {xs[0]}..{xs[-1]} n={len(xs)}')

# складки: кластеры x в зоне y 90..110, внутри x 62..145
pleat_cols = sorted({x for x, y in hat if 92 <= y <= 108 and 62 <= x <= 144})
clusters = []
for x in pleat_cols:
    if clusters and x - clusters[-1][-1] <= 2:
        clusters[-1].append(x)
    else:
        clusters.append([x])
pleats = [(sum(c) / len(c)) for c in clusters if len(c) <= 6]
print('складки x:', pleats)

# линия козырька (строка с максимумом navy внутри 108..124)
band_rows = {y: sum(1 for x, yy in hat if yy == y) for y in range(106, 126)}
seam_y = max(band_rows, key=band_rows.get)
print('козырёк, плотность строк:', band_rows, '-> seam_y =', seam_y)


# --- трассировка силуэта шляпы радиальными лучами ---
def radial_trace(mask, cx, cy, n=720):
    pts = []
    for i in range(n):
        th = 2 * math.pi * i / n
        dx, dy = math.cos(th), math.sin(th)
        last = None
        t = 8.0
        while t < 140:
            x, y = int(round(cx + dx * t)), int(round(cy + dy * t))
            if (x, y) in mask:
                last = (cx + dx * t, cy + dy * t)
            elif last is not None:
                # вышли из маски после попадания — фиксируем последнюю точку
                break
            t += 0.5
        if last:
            pts.append(last)
    return pts


def simplify(pts, eps):
    """Дуглас-Пекер по замкнутому контуру (от точки с min x)."""
    def d(p, a, b):
        ax, ay = a; bx, by = b; px_, py_ = p
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy) or 1e-9
        return abs(dx * (ay - py_) - dy * (ax - px_)) / L

    start = min(range(len(pts)), key=lambda i: pts[i][0])
    pts = pts[start:] + pts[:start]
    keep = [0, len(pts) - 1]

    def rec(i, j):
        if j <= i + 1:
            return
        idx, dist = i + 1, -1.0
        for k in range(i + 1, j):
            dd = d(pts[k], pts[i], pts[j])
            if dd > dist:
                idx, dist = k, dd
        if dist > eps:
            keep.append(idx)
            rec(i, idx)
            rec(idx, j)

    rec(0, len(pts) - 1)
    return [pts[k] for k in sorted(set(keep))]


def chaikin(pts, it=2, closed=True):
    for _ in range(it):
        out = []
        n = len(pts)
        rng = range(n) if closed else range(n - 1)
        for i in rng:
            ax, ay = pts[i]
            bx, by = pts[(i + 1) % n]
            out.append((0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by))
            out.append((0.25 * ax + 0.75 * bx, 0.25 * by + 0.75 * by))
        pts = out
    return pts


# центроид шляпы
cx = sum(p[0] for p in hat) / len(hat)
cy = sum(p[1] for p in hat) / len(hat)
raw = radial_trace(hat, cx, cy, 720)
simp = simplify(raw, 1.1)
smooth = chaikin(simp, 2)
print(f'контур: {len(raw)} -> {len(simp)} -> {len(smooth)} точек')

hat_path = 'M ' + ' L '.join(f'{x:.1f},{y:.1f}' for x, y in smooth) + ' Z'

# --- штрих-код: точные полосы из замеров ---
BARS = [(65, 7, 136, 29), (74, 2, 134, 30), (78, 6, 133, 25), (87, 2, 133, 25),
        (91, 2, 132, 26), (95, 4, 132, 26), (101, 2, 132, 26), (105, 2, 132, 26),
        (109, 2, 132, 26), (113, 5, 132, 26), (120, 2, 133, 25), (126, 4, 134, 24),
        (132, 1, 135, 29), (136, 7, 136, 29)]

# --- уголки ---
MARKS = [(26, 25), (147, 25), (26, 147), (147, 147)]


def marker(x, y):
    return (f'<rect x="{x}" y="{y}" width="34" height="34" fill="none" stroke="{NAVY}" stroke-width="6.5"/>'
            f'<rect x="{x + 10}" y="{y + 10}" width="14" height="14" fill="{NAVY}"/>')


def build_svg(bg=True):
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 211 204">']
    if bg:
        parts.append(f'<rect width="211" height="204" fill="{BG}"/>')
    parts.extend(marker(x, y) for x, y in MARKS)
    # шляпа
    parts.append(f'<path d="{hat_path}" fill="#FFFFFF" stroke="{NAVY}" stroke-width="11" '
                 f'stroke-linejoin="round"/>')
    # шов козырька
    parts.append(f'<path d="M 48,{seam_y} L 158,{seam_y}" stroke="{NAVY}" stroke-width="4.5" stroke-linecap="round"/>')
    # складки
    for bx in pleats:
        parts.append(f'<path d="M {bx:.0f},{seam_y - 2} C {bx - 3:.0f},{seam_y - 10} {bx - 3:.0f},{seam_y - 16} {bx:.0f},{seam_y - 20}" '
                     f'fill="none" stroke="{NAVY}" stroke-width="2.4" stroke-linecap="round"/>')
    # оранжевые акценты (по замерам bbox)
    parts.append(f'<path d="M 53,94 C 54,84 60,76 69,74" fill="none" stroke="{ORANGE}" stroke-width="5" stroke-linecap="round"/>')
    parts.append(f'<path d="M 82,77 C 84,66 92,58 102,58" fill="none" stroke="{ORANGE}" stroke-width="5" stroke-linecap="round"/>')
    # штрих-код
    for x, w, y, hgt in BARS:
        parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{hgt}" fill="{ORANGE}"/>')
    parts.append('</svg>')
    return ''.join(parts)


if __name__ == '__main__':
    import os, cairosvg
    out = '/home/z/my-project/download/logo/final'
    os.makedirs(out, exist_ok=True)
    svg = build_svg()
    open(f'{out}/scanrecipe-logo.svg', 'w').write(svg)
    cairosvg.svg2png(bytestring=svg.encode(), write_to=f'{out}/_redraw_1000.png',
                     output_width=1000, output_height=968)
    orig = im.resize((1000, 968), Image.LANCZOS)
    redraw = Image.open(f'{out}/_redraw_1000.png').convert('RGB')
    mini_o = im.resize((32, 31), Image.LANCZOS).resize((128, 124), Image.NEAREST)
    mini_r = redraw.resize((32, 31), Image.LANCZOS).resize((128, 124), Image.NEAREST)
    sheet = Image.new('RGB', (2160, 1100), '#FFFFFF')
    sheet.paste(orig, (10, 10))
    sheet.paste(redraw, (1060, 10))
    sheet.paste(mini_o, (300, 1010))
    sheet.paste(mini_r, (1370, 1010))
    sheet.save(f'{out}/_compare.png')
    print('done')
