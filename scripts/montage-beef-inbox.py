#!/usr/bin/env python3
# Контакт-листы для входящей пачки B01: 28 фото → 4 листа по 7 (2×4), метка = номер
from PIL import Image, ImageDraw, ImageFont
import glob, os

SRC = sorted(glob.glob('/tmp/photos-inbox/фото для сайта/*.jpg'))
OUT = '/tmp/photo-inbox'
os.makedirs(OUT, exist_ok=True)

try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 52)
except Exception:
    font = ImageFont.load_default()

CELL = 620
COLS = 2
PER = 7
for s in range(0, len(SRC), PER):
    items = list(enumerate(SRC[s:s+PER], s+1))
    rows = (len(items) + COLS - 1)//COLS
    canvas = Image.new('RGB', (COLS*CELL, rows*(CELL+64)), 'white')
    dr = ImageDraw.Draw(canvas)
    for idx, (num, path) in enumerate(items):
        im = Image.open(path).convert('RGB')
        im.thumbnail((CELL, CELL-10))
        r, c = divmod(idx, COLS)
        x0, y0 = c*CELL, r*(CELL+64)
        dr.text((x0+10, y0+4), str(num), fill='black', font=font)
        canvas.paste(im, (x0+(CELL-im.width)//2, y0+60+(CELL-60-im.height)//2 if False else y0+60))
    out = f'{OUT}/sheet{(s//PER)+1}.jpg'
    canvas.save(out, quality=82)
    print(out, len(items), 'фото, метки', items[0][0], '-', items[-1][0])
