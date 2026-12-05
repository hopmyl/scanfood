"""Полный QA старого дизайна: все разделы + все страницы блюд.
Ловим: console errors, pageerror, пустые страницы, битые фото,
горизонтальный overflow, отсутствие ключевых элементов.
"""
import json
import re
import sys
import time

from playwright.sync_api import sync_playwright

BASE = "http://localhost:4173"
REPORT = {"sections": [], "dishes": [], "summary": {}}

SECTIONS = [
    "/", "/pantry", "/shopping", "/scan", "/diary", "/profile",
    "/favorites", "/pro", "/privacy", "/offer",
]


def check_page(page, path, mobile=True):
    entry = {"path": path, "console": [], "pageerrors": []}
    page.goto(BASE + path, wait_until="load", timeout=30000)
    try:
        page.wait_for_load_state("networkidle", timeout=8000)
    except Exception:
        pass
    page.wait_for_timeout(350)
    entry["h1"] = page.locator("h1").first.inner_text() if page.locator("h1").count() else ""
    entry["text_len"] = len(page.locator("body").inner_text())
    entry["overflow"] = page.evaluate(
        "document.scrollingElement.scrollWidth - document.documentElement.clientWidth"
    )
    # битые img
    broken = page.evaluate(
        """Array.from(document.images)
            .filter(i => i.complete && i.naturalWidth === 0 && i.src && !i.src.startsWith('data:'))
            .map(i => i.getAttribute('src'))"""
    )
    entry["broken_imgs"] = broken[:5]
    return entry


def crawl(page, out, limit=None):
    cons = []
    page.on("console", lambda m: cons.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda ex: cons.append("PAGEERROR: " + str(ex)))
    # 1) собрать все ссылки /dish/ из каталога (клик «Показать ещё» до конца)
    page.goto(BASE + "/", wait_until="load", timeout=30000)
    page.wait_for_timeout(600)
    for _ in range(30):
        hrefs_now = page.eval_on_selector_all(
            'a[href^="/dish/"]', "els => els.map(e => e.getAttribute('href'))")
        if len(set(hrefs_now)) >= 281:
            break
        btn = page.locator("button", has_text="Показать ещё")
        if not btn.count():
            break
        btn.first.click()
        page.wait_for_timeout(250)
    hrefs = set(page.eval_on_selector_all(
        'a[href^="/dish/"]', "els => els.map(e => e.getAttribute('href'))"))
    hrefs = sorted(hrefs)
    if limit:
        hrefs = hrefs[:limit]
    out["dish_links_found"] = len(hrefs)
    print(f"links found: {len(hrefs)}", flush=True)

    bad = []
    for i, h in enumerate(hrefs):
        cons.clear()
        e = check_page(page, h)
        e["console"] = list(cons)
        e["pageerrors"] = [c for c in cons if c.startswith("PAGEERROR")]
        e["ok"] = (
            not e["pageerrors"] and not e["console"]
            and e["text_len"] > 80 and e["overflow"] <= 2
            and not e["broken_imgs"]
        )
        if not e["ok"]:
            bad.append(e)
        if (i + 1) % 40 == 0:
            print(f"  {i+1}/{len(hrefs)} done, bad={len(bad)}", flush=True)
    out["bad"] = bad
    out["checked"] = len(hrefs)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # --- разделы: мобильный 360 + десктоп 1360 ---
    for w, h, tag in [(360, 800, "m360"), (1360, 800, "d1360")]:
        ctx = browser.new_context(viewport={"width": w, "height": h})
        page = ctx.new_page()
        cons = []
        page.on("console", lambda m: cons.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda ex: cons.append("PAGEERROR: " + str(ex)))
        for path in SECTIONS:
            cons.clear()
            try:
                e = check_page(page, path)
            except Exception as ex:
                e = {"path": path, "h1": "", "text_len": 0, "overflow": -1,
                     "broken_imgs": [], "pageerrors": [str(ex)], "console": []}
            e["tag"] = tag
            e["console"] = list(cons)
            REPORT["sections"].append(e)
        ctx.close()

    # --- все блюда, мобильный 360 ---
    ctx = browser.new_context(viewport={"width": 360, "height": 800})
    page = ctx.new_page()
    crawl(page, REPORT)
    ctx.close()
    browser.close()

REPORT["summary"]["sections_bad"] = [
    s for s in REPORT["sections"]
    if s["pageerrors"] or s["console"] or s["overflow"] > 2 or s["broken_imgs"]
    or s["text_len"] < 50
]
with open("/tmp/qa-report.json", "w") as f:
    json.dump(REPORT, f, ensure_ascii=False, indent=1)

print("\n=== SUMMARY ===")
print("sections checked:", len(REPORT["sections"]))
print("sections with issues:", len(REPORT["summary"]["sections_bad"]))
for s in REPORT["summary"]["sections_bad"]:
    print(" -", s["tag"], s["path"], "| overflow:", s["overflow"],
          "| errors:", s["console"][:2], s["pageerrors"][:1], "| broken:", s["broken_imgs"][:2],
          "| text_len:", s["text_len"])
print("dishes checked:", REPORT.get("checked"), "bad:", len(REPORT.get("bad", [])))
for d in REPORT.get("bad", [])[:15]:
    print(" -", d["path"], "| overflow:", d["overflow"], "| errs:", d["console"][:1],
          d["pageerrors"][:1], "| broken:", d["broken_imgs"][:1], "| text:", d["text_len"])
