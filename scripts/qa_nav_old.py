"""Съёмка нижнего меню старого дизайна на разных ширинах + все разделы."""
import sys
from playwright.sync_api import sync_playwright

BASE = "http://localhost:4173"

# (имя, url, ширина, высота)
SHOTS = [
    ("nav-360", BASE + "/", 360, 800),
    ("nav-390", BASE + "/", 390, 844),
    ("nav-414", BASE + "/", 414, 896),
]

with sync_playwright() as p:
    browser = p.chromium.launch()
    for name, url, w, h in SHOTS:
        page = browser.new_page(viewport={"width": w, "height": h})
        errs = []
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        page.goto(url, wait_until="networkidle", timeout=45000)
        page.wait_for_timeout(900)
        page.screenshot(path=f"/tmp/render/{name}.png")
        nav = page.locator("nav").first
        if nav.count():
            box = nav.bounding_box()
            print(f"{name}: nav x={box['x']:.0f} w={box['width']:.0f} (viewport {w})")
            # координаты пунктов меню
            labels = nav.locator("a")
            xs = []
            for i in range(labels.count()):
                b = labels.nth(i).bounding_box()
                xs.append(round(b["x"] + b["width"] / 2))
            print(f"  item centers x: {xs}  screen center: {w/2:.0f}")
        if errs:
            print(f"  console errors: {errs[:3]}")
        page.close()
    browser.close()
