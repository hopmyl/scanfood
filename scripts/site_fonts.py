"""Готовит шрифты Unbounded + Onest (кириллица+латиница) для бандла сайта:
- докачивает недостающие начертания (Unbounded 700, Onest 600);
- копирует woff2 в src/fonts/;
- генерирует src/fonts/fonts.css с @font-face (пути для Vite)."""
import re
import os
import shutil
import urllib.request

UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/120.0.0.0 Safari/537.36")
MOCK = "/home/z/my-project/scripts/mockups"
DST = "/home/z/my-project/src/fonts"
os.makedirs(DST, exist_ok=True)

FONTS = [
    ("Unbounded", "unbounded", "wght@400;600;700;800"),
    ("Onest", "onest", "wght@400;500;600;700;900"),
]

css_out = []
for family, slug, axis in FONTS:
    url = f"https://fonts.googleapis.com/css2?family={family.replace(' ', '+')}:{axis}&display=swap"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    css = urllib.request.urlopen(req, timeout=30).read().decode()
    blocks = re.findall(r"/\*\s*([\w-]+)\s*\*/\s*(@font-face\s*\{[^}]+\})", css)
    for subset, block in blocks:
        if subset not in ("cyrillic", "latin"):
            continue
        m_url = re.search(r"url\((https://[^)]+\.woff2)\)", block)
        m_w = re.search(r"font-weight:\s*(\d+)", block)
        m_s = re.search(r"font-style:\s*(\w+)", block)
        if not (m_url and m_w and m_s):
            continue
        fname = f"{slug}-{m_s.group(1)}-{m_w.group(1)}-{subset}.woff2"
        dst = os.path.join(DST, fname)
        src = os.path.join(MOCK, "fonts", fname)
        if not os.path.exists(dst):
            if os.path.exists(src):
                shutil.copy(src, dst)
            else:
                urllib.request.urlretrieve(m_url.group(1), dst)
        block = block.replace(m_url.group(1), f"./{fname}")
        css_out.append(block)

with open(os.path.join(DST, "fonts.css"), "w") as f:
    f.write("/* Локальные шрифты дизайна B: Unbounded (заголовки) + Onest (текст) */\n" + "\n".join(css_out))
print("файлов в src/fonts:", len(os.listdir(DST)), "| faces:", len(css_out))
