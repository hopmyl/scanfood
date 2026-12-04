"""Контрольный скриншот шапки живого сайта после увеличения логотипа."""
from playwright.sync_api import sync_playwright
import os

os.makedirs("download/design", exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch()
    # десктоп 1440 — как смотрит владелец
    pg = b.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
    pg.goto("https://scanrecipe.ru/?cb=logo1", wait_until="networkidle", timeout=60000)
    pg.wait_for_timeout(2500)
    pg.screenshot(path="download/design/live-header-desktop.png")
    # каталог (та же шапка с тэглайном)
    pg.goto("https://scanrecipe.ru/catalog?cb=logo1", wait_until="networkidle", timeout=60000)
    pg.wait_for_timeout(2500)
    pg.screenshot(path="download/design/live-header-catalog.png")
    # мобильный 390 — проверить, что бейдж не съезжает
    m = b.new_page(viewport={"width": 390, "height": 780}, device_scale_factor=2)
    m.goto("https://scanrecipe.ru/?cb=logo1", wait_until="networkidle", timeout=60000)
    m.wait_for_timeout(2500)
    m.screenshot(path="download/design/live-header-mobile.png")
    b.close()
print("done")
