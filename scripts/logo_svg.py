"""Перерисовка логотипа СканРецепт (шеф-шляпа -> штрих-код, QR-уголки) в SVG.

Генерирует master-SVG и рендерит превью для сравнения с оригиналом.
Все координаты подгоняются итеративно по превью.
"""
import cairosvg
from PIL import Image

NAVY = '#1B3858'
ORANGE = '#D26040'
BG = '#F5F5F7'

# ---------- параметры геометрии ----------
P = {
    # QR-уголки: размер, толщина обводки, размер внутреннего квадрата
    'm_size': 34, 'm_stroke': 7, 'm_inner': 11,
    'm_pos': [(22, 24), (153, 24), (22, 146), (153, 146)],
    # шляпа
    'hat_l': (72, 86, 26),    # центр и радиус левого бугра
    'hat_c': (105, 68, 30),   # центрального
    'hat_r': (138, 86, 26),   # правого
    'hat_stroke': 5.5,
    'band': (54, 112, 102, 20, 6),   # x,y,w,h,rx
    # оранжевый акцент
    'swoosh': 'M 76,62 C 86,52 102,48 116,52',
    'swoosh_w': 4.5,
    # складки над козырьком (x основания, высота)
    'pleats': [(85, 18), (105, 20), (125, 18)],
    # штрих-код: (x, ширина, 'O'|'N'), высота
    'bars': [(66, 3, 'O'), (71, 6, 'O'), (79.5, 2.5, 'N'), (84, 5, 'O'),
             (91.5, 2, 'N'), (95.5, 6.5, 'O'), (104, 2.5, 'N'), (108.5, 5, 'O'),
             (116, 2.5, 'N'), (120, 6, 'O'), (128.5, 3, 'N'), (133.5, 5, 'O')],
    'bars_y': 132, 'bars_h': 34,
}


def marker(x: int, y: int) -> str:
    s, inner = P['m_stroke'], P['m_inner']
    m = P['m_size']
    off = (m - inner) / 2
    return (f'<rect x="{x}" y="{y}" width="{m}" height="{m}" fill="none" '
            f'stroke="{NAVY}" stroke-width="{s}"/>'
            f'<rect x="{x + off}" y="{y + off}" width="{inner}" height="{inner}" fill="{NAVY}"/>')


def hat_silhouette() -> str:
    """Единый внешний контур шляпы: три бугра + боковые стенки до козырька."""
    lx, ly, lr = P['hat_l']
    cx, cy, cr = P['hat_c']
    rx, ry, rr = P['hat_r']
    band_y = P['band'][1]
    left_x = lx - lr + 2
    right_x = rx + rr - 2
    d = (
        f'M {left_x},{band_y} '
        f'C {left_x - 4},{ly - 6} {lx - lr},{ly - 14} {lx - lr + 8},{ly - lr + 6} '
        f'C {lx - lr + 14},{ly - lr - 4} {lx + 10},{ly - lr - 2} {cx - 16},{cy - 8} '
        f'C {cx - 12},{cy - cr + 2} {cx - 4},{cy - cr} {cx},{cy - cr} '
        f'C {cx + 4},{cy - cr} {cx + 12},{cy - cr + 2} {cx + 16},{cy - 8} '
        f'C {rx - 10},{ry - rr - 2} {rx + rr - 14},{ry - rr - 4} {rx + rr - 8},{ry - rr + 6} '
        f'C {rx + rr},{ry - 14} {right_x + 4},{ly - 6} {right_x},{band_y} '
        f'Z'
    )
    return f'<path d="{d}" fill="#FFFFFF" stroke="{NAVY}" stroke-width="{P["hat_stroke"]}" stroke-linejoin="round"/>'


def build_svg(bg: bool = True, corners: bool = True, rounded: int = 0) -> str:
    parts = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 211 204">',
    ]
    if bg:
        rx = f' rx="{rounded}"' if rounded else ''
        parts.append(f'<rect width="211" height="204" fill="{BG}"{rx}/>')
    if corners:
        parts.extend(marker(x, y) for x, y in P['m_pos'])

    # шляпа
    parts.append(hat_silhouette())
    # оранжевый акцент по верху
    parts.append(f'<path d="{P["swoosh"]}" fill="none" stroke="{ORANGE}" '
                 f'stroke-width="{P["swoosh_w"]}" stroke-linecap="round"/>')
    # складки над козырьком
    for bx, hh in P['pleats']:
        parts.append(f'<path d="M {bx},114 C {bx - 1.5},114 - hh - 8 {bx - 1.5},{114 - hh} {bx},{114 - hh}" '
                     f'fill="none" stroke="{NAVY}" stroke-width="2"/>')
    # козырёк
    bx, by, bw, bh, brx = P['band']
    parts.append(f'<rect x="{bx}" y="{by}" width="{bw}" height="{bh}" rx="{brx}" '
                 f'fill="#FFFFFF" stroke="{NAVY}" stroke-width="{P["hat_stroke"]}"/>')
    # штрих-код
    y, hgt = P['bars_y'], P['bars_h']
    for x, w, c in P['bars']:
        color = ORANGE if c == 'O' else NAVY
        parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{hgt}" fill="{color}"/>')

    parts.append('</svg>')
    return ''.join(parts)


if __name__ == '__main__':
    import os
    out = '/home/z/my-project/download/logo/final'
    os.makedirs(out, exist_ok=True)

    svg = build_svg()
    open(f'{out}/scanrecipe-logo.svg', 'w').write(svg)

    # превью-сравнение: оригинал (апскейл) vs перерисовка + мини-фавикон 32px
    cairosvg.svg2png(bytestring=svg.encode(), write_to=f'{out}/_redraw_1000.png',
                     output_width=1000, output_height=968)
    orig = Image.open('/home/z/my-project/upload/pasted_image_1796302740765.png').convert('RGB')
    orig_big = orig.resize((1000, 968), Image.LANCZOS)
    redraw = Image.open(f'{out}/_redraw_1000.png').convert('RGB')

    mini_orig = orig.resize((32, 31), Image.LANCZOS).resize((128, 124), Image.NEAREST)
    mini_redraw = redraw.resize((32, 31), Image.LANCZOS).resize((128, 124), Image.NEAREST)

    sheet = Image.new('RGB', (2160, 1100), '#FFFFFF')
    sheet.paste(orig_big, (10, 10))
    sheet.paste(redraw, (1060, 10))
    sheet.paste(mini_orig, (300, 1010))
    sheet.paste(mini_redraw, (1370, 1010))
    sheet.save(f'{out}/_compare.png')
    print('done ->', f'{out}/_compare.png')
