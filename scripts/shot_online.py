"""Скриншоты редизайна «Спокойный планировщик» — локальная проверка перед деплоем.
Запуск: vite preview (порт 4173) должен быть поднят заранее.
"""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173'
OUT = '/tmp/online-shots'

PAGES = [
    ('catalog-desktop', '/', 1440, 900),
    ('catalog-mobile', '/', 390, 844),
    ('pantry-desktop', '/pantry', 1440, 900),
    ('scan-desktop', '/scan', 1440, 900),
    ('scan-mobile', '/scan', 390, 844),
    ('shopping-desktop', '/shopping', 1440, 900),
    ('diary-desktop', '/diary', 1440, 900),
    ('profile-desktop', '/profile', 1440, 900),
]

with sync_playwright() as p:
    browser = p.chromium.launch()
    for name, path, w, h in PAGES:
        page = browser.new_page(viewport={'width': w, 'height': h})
        page.goto(f'{BASE}{path}', wait_until='networkidle')
        page.wait_for_timeout(1200)
        page.screenshot(path=f'{OUT}/{name}.png', full_page=False)
        page.close()
        print(f'ok: {name}')
    browser.close()
print('done')
