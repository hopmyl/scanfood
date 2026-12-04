"""Смоук-тест dist: рендер ключевых экранов без консольных ошибок (аудит 2026-12-04)."""
import asyncio, sys
from pathlib import Path
from playwright.async_api import async_playwright

BASE = 'http://localhost:4173'
OUT = Path('/tmp/render-smoke'); OUT.mkdir(exist_ok=True, parents=True)

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        ctx = await browser.new_context(viewport={'width': 1440, 'height': 960})
        page = await ctx.new_page()
        errors = []
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))

        shots = [
            ('/', 'main'),
            ('/dish/shakshuka', 'dish-shakshuka'),
            ('/dish/avocado-toast', 'dish-paywall'),
            ('/scan', 'scan'),
            ('/profile', 'profile'),
            ('/pro', 'pro'),
            ('/shopping', 'shopping'),
            ('/pantry', 'pantry'),
            ('/privacy', 'privacy'),
        ]
        for path, name in shots:
            await page.goto(BASE + path, wait_until='networkidle')
            await page.wait_for_timeout(400)
            await page.screenshot(path=str(OUT / f'{name}.png'), full_page=False)
            print(f'{name}: ok')

        # Штрих-код на десктопе: высота видоискателя
        await page.goto(BASE + '/scan', wait_until='networkidle')
        await page.get_by_role('button', name='Штрих-код').click()
        await page.wait_for_timeout(600)
        vf = await page.evaluate("""() => {
          const el = document.querySelector('[aria-label="Доставка недостающего"], .aspect-\\\\[3\\\\/4\\\\]') ||
                     [...document.querySelectorAll('div')].find(d => d.className.includes('aspect-[3/4]'));
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        }""")
        print('barcode finder box:', vf)
        await page.screenshot(path=str(OUT / 'scan-barcode-desktop.png'), full_page=False)

        # «Забыли пароль?» на мобильной ширине
        await page.set_viewport_size({'width': 390, 'height': 844})
        await page.goto(BASE + '/profile', wait_until='networkidle')
        await page.get_by_role('button', name='Забыли пароль?').click()
        await page.wait_for_timeout(300)
        print('forgot visible:', await page.get_by_text('Составить письмо').is_visible())
        await page.screenshot(path=str(OUT / 'profile-forgot-m.png'), full_page=False)

        print('console errors:', len(errors))
        for e in errors[:5]: print('  ERR:', e[:180])
        await browser.close()
        sys.exit(1 if errors else 0)

asyncio.run(main())
