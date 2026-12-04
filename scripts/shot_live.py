"""Скриншот живого сайта scanrecipe.ru для сравнения «до/после»."""
from playwright.sync_api import sync_playwright
import os

os.makedirs("/tmp/live", exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
    pg.goto("https://scanrecipe.ru/", wait_until="networkidle", timeout=60000)
    pg.wait_for_timeout(2500)
    pg.screenshot(path="/tmp/live/live-top.png")
    pg.screenshot(path="/tmp/live/live-full.png", full_page=True)
    b.close()
print("done")
