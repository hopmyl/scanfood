"""Верификация дизайна B и чистки текстов на живом scanrecipe.ru."""
from playwright.sync_api import sync_playwright
import os

OUT = "/tmp/verify-b"
os.makedirs(OUT, exist_ok=True)
SITE = "https://scanrecipe.ru"
results = []

def check(name, ok, detail=""):
    results.append(("OK " if ok else "FAIL", name, detail))

with sync_playwright() as p:
    b = p.chromium.launch()
    # ---------- десктоп ----------
    pg = b.new_page(viewport={"width": 1440, "height": 900}, locale="ru-RU")
    pg.goto(SITE + "/", wait_until="networkidle", timeout=60000)
    pg.wait_for_timeout(1200)
    bundle = pg.evaluate("performance.getEntriesByType('resource').map(r=>r.name).find(n=>/index-[A-Za-z0-9]+\\.js/.test(n)) || ''")
    check("бандл свежий Bf0CfDpj", "Bf0CfDpj" in bundle, bundle)
    theme = pg.evaluate("document.documentElement.dataset.theme")
    check("тема dark по умолчанию", theme == "dark", theme)
    bg = pg.evaluate("getComputedStyle(document.body).backgroundColor")
    check("фон #141110", bg == "rgb(20, 17, 16)", bg)
    tex = pg.evaluate("getComputedStyle(document.body).backgroundImage.length > 50")
    check("свечение + сетка на фоне", tex)
    f_un = pg.evaluate("document.fonts.check('16px Unbounded')")
    f_on = pg.evaluate("document.fonts.check('16px Onest')")
    check("шрифты Unbounded+Onest загружены", f_un and f_on, f"unbounded={f_un} onest={f_on}")
    brand_font = pg.evaluate("getComputedStyle(document.querySelector('header h1')).fontFamily")
    check("логотип — Unbounded", "Unbounded" in brand_font, brand_font[:40])
    badge = pg.locator("header a[href='/pro']").last.inner_text()
    check("бейдж «Гость»", "Гость" in badge, badge)
    body = pg.inner_text("body")
    check("нет «Партнёрские ссылки» на /", "Партнёрские" not in body)
    pg.screenshot(path=f"{OUT}/catalog-dark.png")

    # скан: тёмный, окно камеры ограничено
    pg.goto(SITE + "/scan", wait_until="networkidle", timeout=60000)
    pg.get_by_role("button", name="Штрих-код").click()
    pg.wait_for_timeout(1200)
    box = pg.locator("div.aspect-\\[3\\/4\\]").last.bounding_box()
    h = box["height"] if box else 0
    check("окно камеры ≤ 620px", 0 < h <= 620, f"height={h:.0f}")
    body = pg.inner_text("body")
    check("нет «OpenRouter» в UI", "OpenRouter" not in body and "ключ" not in body)
    pg.screenshot(path=f"{OUT}/scan-dark.png")

    # pro: тёмные карточки, amber-PRO, тексты
    pg.goto(SITE + "/pro", wait_until="networkidle", timeout=60000)
    body = pg.inner_text("body")
    check("Семья 890 ₽/мес", "890 ₽/мес" in body)
    check("Подборки под цели", "Подборки под цели" in body and "PRO-подборки" not in body)
    pg.screenshot(path=f"{OUT}/pro-dark.png")

    # покупки: добавляем позицию → блок доставки без партнёрского текста
    pg.goto(SITE + "/shopping", wait_until="networkidle", timeout=60000)
    inp = pg.get_by_placeholder(re_place := "Например: молоко, сметана…") if False else pg.locator("input[placeholder]").first
    inp.fill("молоко")
    inp.press("Enter")
    pg.wait_for_timeout(800)
    body = pg.inner_text("body")
    check("блок доставки появился", "Заказать в 1 клик" in body)
    check("дисклеймер партнёрок удалён", "процент от заказа" not in body and "Партнёрские" not in body)
    pg.screenshot(path=f"{OUT}/shopping-dark.png")

    # блюдо: название в Onest, сырники 150 г
    pg.goto(SITE + "/dish/cottage-cheese-pancakes", wait_until="networkidle", timeout=60000)
    h1_font = pg.evaluate("getComputedStyle(document.querySelector('h1')).fontFamily")
    check("название блюда — Onest", "Onest" in h1_font, h1_font[:40])
    body = pg.inner_text("body")
    check("сырники 150 г", "150" in body and "400 г" not in body)
    pg.screenshot(path=f"{OUT}/dish-dark.png")

    # FORBIDDEN
    for path in ["/", "/pro", "/scan"]:
        pg.goto(SITE + path, wait_until="networkidle", timeout=60000)
        body = pg.inner_text("body")
        check(f"FORBIDDEN отсутствует {path}",
              not ("бумажных рецептов" in body or "сканирование бумажных" in body or "скан бумажных" in body))

    # ---------- мобильный ----------
    m = b.new_page(viewport={"width": 390, "height": 844}, locale="ru-RU", is_mobile=True, has_touch=True)
    m.goto(SITE + "/", wait_until="networkidle", timeout=60000)
    m.wait_for_timeout(1000)
    # не появилось ли горизонтального скролла из-за Unbounded
    overflow = m.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
    check("мобильный: без горизонтального скролла", overflow <= 1, f"overflow={overflow}px")
    m.screenshot(path=f"{OUT}/mobile-catalog.png")
    m.goto(SITE + "/dish/cottage-cheese-pancakes", wait_until="networkidle", timeout=60000)
    overflow = m.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
    check("мобильный блюдо: без скролла", overflow <= 1, f"overflow={overflow}px")
    m.screenshot(path=f"{OUT}/mobile-dish.png")
    b.close()

print()
fails = 0
for st, name, detail in results:
    print(st, name, ("— " + str(detail) if detail and st == "FAIL" else ""))
    fails += st == "FAIL"
print(f"\nИтог: {len(results)-fails}/{len(results)} OK")
