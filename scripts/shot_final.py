"""Финальная проверка: .ru восстановлен (десктоп+мобайл), .online капсула на 360px."""
from playwright.sync_api import sync_playwright

SHOTS = [
    ("https://scanrecipe.ru/", "final-ru-desktop", 1360, 800),
    ("https://scanrecipe.ru/", "final-ru-mobile", 360, 800),
    ("https://scanrecipe.online/", "final-online-360", 360, 800),
]

with sync_playwright() as p:
    browser = p.chromium.launch()
    for url, name, w, h in SHOTS:
        page = browser.new_page(viewport={"width": w, "height": h})
        try:
            page.goto(url, wait_until="networkidle", timeout=45000)
            page.wait_for_timeout(1000)
            nav = page.locator("nav").first
            if nav.count():
                b = nav.bounding_box()
                print(f"{name}: nav x={b['x']:.0f} w={b['width']:.0f} (viewport {w})")
            page.screenshot(path=f"/tmp/render/{name}.png")
            print(f"ok: {name}")
        except Exception as e:
            print(f"FAIL {name}: {e}")
        finally:
            page.close()
    browser.close()
