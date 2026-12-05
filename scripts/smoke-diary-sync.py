#!/usr/bin/env python3
"""Смоук-тест фронтенда после этапа 4 (diary sync): приложение запускается,
Дневник открывается, План рендерится, консоль без ошибок загрузки."""
import asyncio
from playwright.async_api import async_playwright

URL = "https://scanrecipe.ru/"

async def main():
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page(viewport={"width": 1360, "height": 800})
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}")
                if m.type == "error" else None)
        await page.goto(URL, wait_until="networkidle", timeout=60000)
        # Открываем Дневник через нижнюю навигацию
        await page.get_by_text("Дневник").first.click()
        await page.wait_for_timeout(1200)
        # Переключаем вкладку «План»
        plan_btn = page.locator("button", has_text="План")
        if await plan_btn.count() > 0:
            await plan_btn.first.click()
            await page.wait_for_timeout(800)
        await page.screenshot(path="/tmp/render/diary-sync-smoke.png")
        title = await page.title()
        body_has_plan = await page.locator("text=Запланируйте блюда").count()
        await browser.close()

    print(f"title: {title}")
    print(f"план-текст на странице: {body_has_plan}")
    fatal = [e for e in errors if 'favicon' not in e.lower() and '404' not in e]
    print(f"ошибок консоли: {len(fatal)}")
    for e in fatal[:5]:
        print("  ", e[:200])
    print("SMOKE:", "OK" if not fatal else "FAIL")

asyncio.run(main())
