"""Рендер дизайн-макетов главной страницы в скриншоты."""
from playwright.sync_api import sync_playwright
import os

BASE = "/home/z/my-project/scripts/mockups"
OUT = "/home/z/my-project/download/design"
os.makedirs(OUT, exist_ok=True)

PAGES = [
    ("variant-a-editorial.html", "A-redakciya.png"),
    ("variant-b-dark.html", "B-dark-chef.png"),
    ("variant-c-fresh.html", "C-svezhiy-rynok.png"),
]

with sync_playwright() as p:
    b = p.chromium.launch()
    for src, dst in PAGES:
        pg = b.new_page(viewport={"width": 1440, "height": 960}, device_scale_factor=2)
        pg.goto(f"file://{BASE}/{src}", wait_until="networkidle", timeout=60000)
        pg.evaluate("document.fonts.ready")
        pg.wait_for_timeout(800)
        pg.screenshot(path=f"{OUT}/{dst}", full_page=True)
        pg.close()
        print("ok:", dst)
    b.close()
