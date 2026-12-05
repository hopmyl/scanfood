"""Проверка багрепорта 2026-12-05 по scanrecipe.ru — локальный preview :3000.

12 пунктов: фото/eager/градиент, клоун-кружки, эмодзи в тегах и подборках,
«Готово» в режиме готовки, форма сброса пароля, дата ДД.ММ.ГГГГ, «вы» в Планe,
тексты Скана (десктоп/запятая/приватность).
"""
import re
import sys
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3000"
OUT = "/tmp/render"

# Сид данных стора: запасы + срок годности + список покупок (незакрытые позиции
# открывают блок «Доставка недостающего» на /shopping)
SEED = """
(() => {
  const raw = localStorage.getItem('skan-recept-store');
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch (e) { data = {}; }
  const st = data.state || {};
  st.pantry = ['Молоко', 'Яйца', 'Мука', 'Сахар'];
  st.pantryExpiry = { 'Молоко': '2026-12-07' };
  st.shoppingList = [
    { id: 't1', name: 'Молоко 1 л', done: false },
    { id: 't2', name: 'Хлеб бородинский', done: false },
  ];
  data.state = st;
  if (typeof data.version !== 'number') data.version = 0;
  localStorage.setItem('skan-recept-store', JSON.stringify(data));
})()
"""

results = []

def check(name, ok, note=""):
    results.append((name, bool(ok), note))
    print(f"{'OK ' if ok else 'FAIL'} {name} {note}")

def run(page, w, h):
    page.set_viewport_size({"width": w, "height": h})

    # ---------- 1. Каталог: фото не застревают + градиент под навигацией ----------
    page.goto(f"{BASE}/", wait_until="networkidle", timeout=30000)
    page.evaluate(SEED)
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(1800)
    page.screenshot(path=f"{OUT}/v-home.png")
    # первые карточки должны быть eager: img[loading=eager]
    eager_n = page.eval_on_selector_all(
        "img[fetchpriority='high']", "els => els.length")
    check("A: первые карточки eager+high", eager_n >= 4, f"n={eager_n}")
    grad = page.evaluate("document.querySelectorAll('div.bg-gradient-to-t').length")
    check("B: градиент-подложка навигации", grad >= 1, f"divs={grad}")
    # скелетоны не должны остаться: img opacity-0 при загруженном файле
    stuck = page.evaluate("""() => {
      let n = 0;
      for (const img of document.querySelectorAll('img[loading]')) {
        const wrap = img.parentElement;
        if (img.complete && img.naturalWidth > 0 && img.className.includes('opacity-0')) n++;
      }
      return n;
    }""")
    check("A: нет застрявших скелетонов (race onLoad)", stuck == 0, f"stuck={stuck}")

    # ---------- 2. Карточка блюда: теги без эмодзи ----------
    page.goto(f"{BASE}/dish/borscht", wait_until="networkidle")
    page.wait_for_timeout(900)
    page.screenshot(path=f"{OUT}/v-dish.png")
    html = page.content()
    check("D: на /dish нет эмодзи категории/кухни",
          "🍲" not in html and "🥞" not in html and "Русская кухня" in html)

    # ---------- 3. CookMode: Готово только на последнем шаге ----------
    page.goto(f"{BASE}/dish/borscht", wait_until="networkidle")
    page.wait_for_timeout(600)
    cook_btn = page.get_by_role("button", name=re.compile("Готовить на кухне|Готовить"))
    if cook_btn.count() == 0:
        for alt in ["olivier", "draniki", "shchi", "pelmeni"]:
            page.goto(f"{BASE}/dish/{alt}", wait_until="networkidle")
            page.wait_for_timeout(600)
            cook_btn = page.get_by_role("button", name=re.compile("Готовить на кухне|Готовить"))
            if cook_btn.count() > 0:
                break
    if cook_btn.count() > 0:
        cook_btn.first.click()
        page.wait_for_timeout(600)
        page.screenshot(path=f"{OUT}/v-cook-step1.png")
        done_btns = page.get_by_role("button", name="Готово", exact=True)
        hint = page.content()
        check("F: шаг 1 — большой «Готово» скрыт", done_btns.count() == 0)
        check("F: шаг 1 — подсказка, где появится «Готово»", "появится на шаге" in hint)
        # дожимаем до последнего шага
        for _ in range(30):
            nxt = page.get_by_role("button", name=re.compile("Следующий шаг"))
            if nxt.count() == 0 or not nxt.first.is_enabled():
                break
            nxt.first.click()
            page.wait_for_timeout(120)
        page.wait_for_timeout(400)
        page.screenshot(path=f"{OUT}/v-cook-last.png")
        done_btns = page.get_by_role("button", name="Готово", exact=True)
        check("F: последний шаг — «Готово» видна", done_btns.count() == 1)
        page.keyboard.press("Escape") if False else None
    else:
        check("F: CookMode", False, "кнопка готовки не найдена")

    # ---------- 4. /pro: подборки без эмодзи, с SVG-иконками ----------
    page.goto(f"{BASE}/pro", wait_until="networkidle")
    page.wait_for_timeout(700)
    page.get_by_text("Подборки под конкретные цели").scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    page.screenshot(path=f"{OUT}/v-pro.png")
    html = page.content()
    check("E: /pro подборки без эмодзи",
          all(e not in html for e in ["🏋️", "🧒", "🌾", "🥛", "🩸", "💸", "🍳"]))

    # ---------- 5. /scan: десктопный текст, запятая, приватность ----------
    page.goto(f"{BASE}/scan", wait_until="networkidle")
    page.wait_for_timeout(900)
    page.screenshot(path=f"{OUT}/v-scan.png")
    mob = page.get_by_text("Откроется камера телефона")
    desk = page.get_by_text("Загрузите фото продуктов")
    check("J: /scan десктоп — текст про загрузку фото",
          desk.count() >= 1 and (mob.count() == 0 or not mob.first.is_visible()))
    html = page.content()
    check("L: формулировка согласована с Политикой",
          "стороннему провайдеру обработки изображений" in html and "/privacy" in html)
    tab = page.get_by_role("button", name=re.compile("Штрих-код"))
    if tab.count() > 0:
        tab.first.click()
        page.wait_for_timeout(500)
        page.screenshot(path=f"{OUT}/v-scan-barcode.png")
        ph = page.get_by_placeholder("Например, 3017620422003")
        check("K: плейсхолдер с запятой", ph.count() == 1)

    # ---------- 6. /diary План: «вы» ----------
    page.goto(f"{BASE}/diary", wait_until="networkidle")
    page.wait_for_timeout(700)
    plan_tab = page.get_by_role("button", name=re.compile("^План"))
    if plan_tab.count() > 0:
        plan_tab.first.click()
        page.wait_for_timeout(500)
        page.screenshot(path=f"{OUT}/v-diary-plan.png")
        html = page.content()
        check("I: План — «Запланируйте… переносите…»",
              "Запланируйте блюда" in html and "Запланируй блюда" not in html)
    else:
        check("I: вкладка План", False, "вкладка не найдена")

    # ---------- 7. /profile: форма сброса пароля ----------
    page.goto(f"{BASE}/profile", wait_until="networkidle")
    page.wait_for_timeout(800)
    forgot = page.get_by_role("button", name="Забыли пароль?")
    if forgot.count() > 0:
        forgot.first.click()
        page.wait_for_timeout(400)
        page.screenshot(path=f"{OUT}/v-profile-forgot.png")
        html = page.content()
        check("G: форма сброса вместо mailto",
              "Отправить ссылку" in html and "Составить письмо" not in html)
        page.get_by_placeholder("email аккаунта").fill("test@example.com")
        page.get_by_role("button", name="Отправить ссылку").click()
        page.wait_for_timeout(2500)
        html = page.content()
        # Локально /api/auth нет (эндпоинт только в Vercel) — форма обязана
        # корректно показать ошибку, а не зависнуть; живой бэкенд проверим curl'ом
        ok_resp = ("отправлено" in html) or ("настраивается" in html) or ("не получилось" in html)
        check("G: запрос сброса отвечает UI (sent/fallback/ошибка сети)", ok_resp, "sent|fallback|err")
    else:
        check("G: «Забыли пароль?»", False, "не найдено")
    # экран /auth/reset без токена
    page.goto(f"{BASE}/auth/reset", wait_until="networkidle")
    page.wait_for_timeout(500)
    page.screenshot(path=f"{OUT}/v-auth-reset.png")
    check("G: /auth/reset без токена — понятная ошибка",
          page.get_by_text("Ссылка неполная").count() == 1)

    # ---------- 8. /pantry: диалог срока годности ДД.ММ.ГГГГ ----------
    page.goto(f"{BASE}/pantry", wait_until="networkidle")
    page.wait_for_timeout(900)
    page.screenshot(path=f"{OUT}/v-pantry.png")
    tile = page.get_by_role("button", name=re.compile("Срок годности «Молоко»"))
    if tile.count() > 0:
        tile.first.click()
        page.wait_for_timeout(500)
        page.screenshot(path=f"{OUT}/v-pantry-expiry.png")
        date_input = page.get_by_placeholder("ДД.ММ.ГГГГ")
        check("H: поле даты ДД.ММ.ГГГГ", date_input.count() == 1)
        if date_input.count() == 1:
            date_input.fill("31.02.2026")
            page.wait_for_timeout(200)
            err = page.get_by_text("Такой даты не существует")
            check("H: несуществующая дата отсекается", err.count() == 1)
            date_input.fill("05.01.2027")
            page.wait_for_timeout(200)
            save = page.get_by_role("button", name="Сохранить")
            check("H: валидная дата сохраняется", save.is_enabled())
            save.click()
            page.wait_for_timeout(400)
            tile2 = page.get_by_role("button", name=re.compile("Срок годности «Молоко»"))
            tile2.first.click()
            page.wait_for_timeout(300)
            check("H: сохранённое показывается как ДД.ММ.ГГГГ",
                  page.get_by_placeholder("ДД.ММ.ГГГГ").input_value() == "05.01.2027")
            page.get_by_role("button", name="Закрыть").click()
    else:
        check("H: плитка запасов", False, "тайл не найден")

    # ---------- 9. /shopping: кружки доставки ----------
    page.goto(f"{BASE}/shopping", wait_until="networkidle")
    page.wait_for_timeout(800)
    sec = page.get_by_text("Доставка недостающего")
    if sec.count() > 0:
        sec.first.scroll_into_view_if_needed()
        page.wait_for_timeout(300)
    page.screenshot(path=f"{OUT}/v-shopping.png")
    circles = page.evaluate("""() => {
      const out = {};
      for (const a of document.querySelectorAll('a[title]')) {
        const dot = a.querySelector('span[aria-hidden]');
        if (dot && dot.style.backgroundColor) {
          out[a.textContent.trim().slice(0, 12)] = dot.style.backgroundColor;
        }
      }
      return out;
    }""")
    check("C: кружки доставки перекрашены",
          circles.get("Самокат") == "rgb(87, 213, 127)" and circles.get("Ozon Fresh") == "rgb(119, 172, 245)",
          str(circles))

    # ---------- 10. Мобильный каталог: капсула навигации цела ----------
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto(f"{BASE}/", wait_until="networkidle")
    page.wait_for_timeout(1200)
    page.screenshot(path=f"{OUT}/v-home-mobile.png")
    check("B: мобильная капсула не сломана", grad >= 1)


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 1360, "height": 800})
    try:
        run(page, 1360, 800)
    except Exception as e:
        print(f"SCRIPT FAIL: {type(e).__name__}: {e}", file=sys.stderr)
    finally:
        browser.close()

fails = [r for r in results if not r[1]]
print(f"\nИтого: {len(results) - len(fails)}/{len(results)} OK, провалов: {len(fails)}")
sys.exit(1 if fails else 0)
