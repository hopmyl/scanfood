"""Скачивание шрифтов Google Fonts (кириллица+латиница) для макетов.
Генерирует fonts.css с локальными @font-face."""
import re
import urllib.request
import os

UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/120.0.0.0 Safari/537.36")
OUT = "/home/z/my-project/scripts/mockups/fonts"
os.makedirs(OUT, exist_ok=True)

FONTS = [
    ("Playfair Display", "playfair", "wght@500;600;700;800"),
    ("Golos Text", "golos", "wght@400;500;600;700"),
    ("Unbounded", "unbounded", "wght@400;600;800"),
    ("Onest", "onest", "wght@400;500;700;900"),
    ("JetBrains Mono", "jbmono", "wght@400;500;700"),
]

css_out = []
for family, slug, axis in FONTS:
    url = f"https://fonts.googleapis.com/css2?family={family.replace(' ', '+')}:{axis}&display=swap"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    css = urllib.request.urlopen(req, timeout=30).read().decode()
    # блоки вида /* cyrillic */ @font-face { ... }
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
        path = os.path.join(OUT, fname)
        if not os.path.exists(path):
            urllib.request.urlretrieve(m_url.group(1), path)
        block = block.replace(m_url.group(1), f"fonts/{fname}")
        css_out.append(f"/* {family} {subset} */\n{block}")

with open(os.path.join(OUT, "..", "fonts.css"), "w") as f:
    f.write("\n".join(css_out))
print("files:", len(os.listdir(OUT)), "| faces:", len(css_out))
