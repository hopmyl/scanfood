"""Визуальная проверка логотипа x2: скриншоты шапки .ru и .online."""
import sys
from playwright.sync_api import sync_playwright

SHOTS = [
    ("https://scanrecipe.ru/", "ru-desktop", 1360, 800),
    ("https://scanrecipe.ru/", "ru-mobile", 390, 844),
    ("http://scanrecipe.online/", "online-desktop", 1360, 800),
]

with sync_playwright() as p:
    browser = p.chromium.launch()
    for url, name, w, h in SHOTS:
        page = browser.new_page(viewport={"width": w, "height": h})
        try:
            page.goto(url, wait_until="networkidle", timeout=45000)
            page.wait_for_timeout(1200)
            page.screenshot(path=f"/tmp/render/{name}.png")
            print(f"ok: {name}")
        except Exception as e:
            print(f"FAIL {name}: {type(e).__name__}: {e}", file=sys.stderr)
        finally:
            page.close()
    browser.close()
