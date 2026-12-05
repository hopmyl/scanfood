"""Измерение выравнивания капсулы-навигации нового дизайна на живом .ru."""
from playwright.sync_api import sync_playwright

for w, h in [(360, 800), (390, 844)]:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": w, "height": h})
        page.goto("https://scanrecipe.ru/", wait_until="networkidle", timeout=45000)
        page.wait_for_timeout(900)
        nav = page.locator("nav").first
        box = nav.bounding_box()
        print(f"w={w}: nav x={box['x']:.0f} w={box['width']:.0f} -> края {box['x']:.0f}..{box['x']+box['width']:.0f}, центры: nav {(box['x']+box['width']/2):.0f} vs экран {w/2:.0f}")
        labels = nav.locator("a")
        xs = []
        for i in range(labels.count()):
            b = labels.nth(i).bounding_box()
            xs.append(round(b["x"] + b["width"] / 2))
        print(f"  item centers: {xs} (идеально: {[round(w*(i+0.5)/6) for i in range(6)]})")
        page.screenshot(path=f"/tmp/render/new-nav-{w}.png")
        browser.close()
