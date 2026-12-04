"""Проверка багфикс-батча 2026-12-04 на живом scanrecipe.ru (fresh session)."""
from playwright.sync_api import sync_playwright
import os

OUT = "/tmp/verify"
os.makedirs(OUT, exist_ok=True)
SITE = "https://scanrecipe.ru"
results = []

def check(name, ok, detail=""):
    results.append(("OK " if ok else "FAIL", name, detail))

with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, locale="ru-RU")
    pg = ctx.new_page()

    # --- Каталог: бандл, шапка, бейдж «Гость» ---
    pg.goto(SITE + "/", wait_until="networkidle", timeout=60000)
    pg.wait_for_timeout(1200)
    bundle = pg.evaluate("performance.getEntriesByType('resource').map(r=>r.name).find(n=>/index-[A-Za-z0-9]+\\.js/.test(n)) || ''")
    check("бандл свежий B3n0HobD", "B3n0HobD" in bundle, bundle)
    header_svg = pg.locator("header svg").count()
    check("логотип-SVG в шапке каталога", header_svg >= 1, f"svg={header_svg}")
    badge = pg.locator("header a[href='/pro']").last.inner_text()
    check("бейдж «Гость» на каталоге", "Гость" in badge, badge)
    pg.screenshot(path=f"{OUT}/catalog.png")

    # --- Скан → Штрих-код: окно камеры ограничено ---
    pg.goto(SITE + "/scan", wait_until="networkidle", timeout=60000)
    pg.get_by_role("button", name="Штрих-код").click()
    pg.wait_for_timeout(1500)
    box = pg.locator("div.aspect-\\[3\\/4\\]").last.bounding_box()
    h = box["height"] if box else 0
    check("окно камеры ≤ 620px на десктопе", 0 < h <= 620, f"height={h:.0f}")
    denied = pg.get_by_text("Нет доступа к камере")
    denied_visible = denied.count() > 0 and denied.first.is_visible()
    check("«Нет доступа к камере» видно", denied_visible)
    manual = pg.get_by_text("Или введи код вручную")
    check("ручной ввод кода в экране", manual.count() > 0 and manual.first.bounding_box()["y"] < 900,
          f"y={(manual.first.bounding_box() or {}).get('y')}")
    pg.screenshot(path=f"{OUT}/scan-barcode.png")

    # --- /pro: тарифы и подборки ---
    pg.goto(SITE + "/pro", wait_until="networkidle", timeout=60000)
    body = pg.inner_text("body")
    check("Семья: «890 ₽/мес»", "890 ₽/мес" in body.replace("\u00a0", " ") or "890 ₽/мес" in body)
    check("нет «PRO-подборки»", "PRO-подборки" not in body)
    check("есть «Подборки под цели»", "Подборки под цели" in body)
    check("оплата: карты/SberPay/T-Pay/СБП", "SberPay" in body and "СБП" in body)
    check("Месяц: «199 ₽/мес»", "199 ₽/мес" in body)
    check("Год: «1 490 ₽/год»", "1 490 ₽/год" in body.replace("\u00a0", " ") or "1 490 ₽/год" in body)

    # --- Сырники: 150 г на порцию ---
    pg.goto(SITE + "/dish/cottage-cheese-pancakes", wait_until="networkidle", timeout=60000)
    pg.wait_for_timeout(800)
    ing = pg.locator("li", has_text="Творог").first.inner_text()
    check("сырники: творог 150 г", "150" in ing and "400" not in ing, ing.strip()[:60])

    # --- Профиль: «Забыли пароль?» ---
    pg.goto(SITE + "/profile", wait_until="networkidle", timeout=60000)
    forgot = pg.get_by_role("button", name="Забыли пароль?")
    check("ссылка «Забыли пароль?»", forgot.count() > 0)
    forgot.first.click()
    pg.wait_for_timeout(400)
    check("панель сброса с support@", "support@scanrecipe.ru" in pg.inner_text("body"))
    check("шапка с логотипом на профиле", pg.locator("header svg").count() >= 1)
    pg.screenshot(path=f"{OUT}/profile.png")

    # --- Шапки на остальных вкладках ---
    for path in ["/pantry", "/shopping", "/diary", "/favorites"]:
        pg.goto(SITE + path, wait_until="networkidle", timeout=60000)
        ok = pg.locator("header svg").count() >= 1 and "Гость" in pg.locator("header a[href='/pro']").last.inner_text()
        check(f"шапка+«Гость» на {path}", ok)

    # --- Запрещённая тема ---
    for path in ["/", "/pro", "/scan"]:
        pg.goto(SITE + path, wait_until="networkidle", timeout=60000)
        body = pg.inner_text("body")
        bad = ("бумажных рецептов" in body) or ("сканирование бумажных" in body) or ("скан бумажных" in body)
        check(f"FORBIDDEN отсутствует на {path}", not bad)
    b.close()

print()
fails = 0
for st, name, detail in results:
    print(st, name, ("— " + str(detail) if detail and st == "FAIL" else ""))
    fails += st == "FAIL"
print(f"\nИтог: {len(results)-fails}/{len(results)} OK")
