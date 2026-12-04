# -*- coding: utf-8 -*-
"""Скриншот шапки live-сайта (проверка размера логотипа после деплоя)."""
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page(viewport={'width': 1440, 'height': 420}, device_scale_factor=2)
        await page.goto('https://scanrecipe.ru/', wait_until='networkidle', timeout=45000)
        await page.wait_for_timeout(1500)
        await page.screenshot(path='/tmp/live/header.png', clip={'x': 0, 'y': 0, 'width': 1440, 'height': 200})
        # Логотип: фактический размер SVG-марки
        box = await page.evaluate('''() => {
            const svg = document.querySelector('header svg');
            if (!svg) return null;
            const r = svg.getBoundingClientRect();
            const h1 = document.querySelector('header h1') || document.querySelector('header a');
            const r2 = h1 ? h1.getBoundingClientRect() : null;
            return {mark: {w: r.width, h: r.height}, title: r2 ? {w: r2.width, h: r2.height, fs: getComputedStyle(h1).fontSize} : null};
        }''')
        print('LOGO BOX:', box)
        await browser.close()

asyncio.run(main())
