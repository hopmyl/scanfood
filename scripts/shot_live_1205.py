"""Контроль живого scanrecipe.ru после деплоя багфиксов 2026-12-05."""
import sys
from playwright.sync_api import sync_playwright

SHOTS = [
    ("https://scanrecipe.ru/", "live-home", 1360, 800),
    ("https://scanrecipe.ru/", "live-home-m", 390, 844),
    ("https://scanrecipe.ru/pro", "live-pro", 1360, 800),
    ("https://scanrecipe.ru/scan", "live-scan", 1360, 800),
]

with sync_playwright() as p:
    browser = p.chromium.launch()
    for url, name, w, h in SHOTS:
        page = browser.new_page(viewport={"width": w, "height": h})
        try:
            page.goto(url, wait_until="networkidle", timeout=45000)
            page.wait_for_timeout(1800)
            if name == "live-pro":
                page.get_by_text("Подборки под конкретные цели").scroll_into_view_if_needed()
                page.wait_for_timeout(600)
            page.screenshot(path=f"/tmp/render/{name}.png")
            print(f"ok: {name}")
        except Exception as e:
            print(f"FAIL {name}: {type(e).__name__}: {e}", file=sys.stderr)
        finally:
            page.close()
    browser.close()
