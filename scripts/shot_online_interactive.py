"""Интерактивные проверки: режим Список, панель «Все фильтры», вкладка штрих-кода."""
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:4173'
OUT = '/tmp/online-shots'

with sync_playwright() as p:
    browser = p.chromium.launch()

    # 1) Режим «Список» (десктоп)
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.goto(f'{BASE}/', wait_until='networkidle')
    page.get_by_role('tab', name='Список').click()
    page.wait_for_timeout(1500)
    page.screenshot(path=f'{OUT}/list-desktop.png')
    page.close()
    print('ok: list-desktop')

    # 2) Панель «Все фильтры» (десктоп)
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.goto(f'{BASE}/', wait_until='networkidle')
    page.get_by_role('button', name='Все фильтры').click()
    page.wait_for_timeout(600)
    page.screenshot(path=f'{OUT}/filters-desktop.png')
    page.close()
    print('ok: filters-desktop')

    # 3) Вкладка «Штрих-код» (десктоп) — камера ≤520×340, форма на первом экране
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.goto(f'{BASE}/scan', wait_until='networkidle')
    page.get_by_role('button', name='Штрих-код').click()
    page.wait_for_timeout(1500)
    page.screenshot(path=f'{OUT}/barcode-desktop.png')
    # размер видоискателя
    box = page.locator('.barcode-laser').first.bounding_box()
    print('laser box:', box)
    page.close()
    print('ok: barcode-desktop')

    browser.close()
print('done')
