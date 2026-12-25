# Деплой СканРецепт на Vercel (бесплатно)

## Что уже готово

- `api/scan.ts` и `api/barcode.ts` — serverless-функции Vercel. Они **самодостаточные**
  (без импортов из `../server/…`): Vercel собирает `api/*.ts` как ESM, а Node-ESM
  не разрешает импорты без расширения файла — из-за этого функция падает с
  FUNCTION_INVOCATION_FAILED. Логика продублирована из `server/scan-core.ts`.
- `server/scan-core.ts` — ядро для локальной разработки (`scan-api.ts`, Vite-плагин):
  поддерживает оба провайдера (gemini и zai).
- `api/ping.ts` — диагностический: `GET /api/ping` → `{ ok, node, hasGeminiKey }`.
- `vercel.json` — SPA-роутинг (React Router) + таймаут функций 60 с + rewrite `/admin`.
- **Этап 1 (2026-12-02)**: аккаунты email+пароль, админка `/admin`, серверные
  недельные квоты сканов — шаги настройки в **STAGE1_SETUP.md**. Каноник
  логики — `server/auth-core.ts` (SYNC-блоки в api/auth.ts, api/scan.ts,
  api/admin.ts; сверка — `node scripts/check-api-sync.mjs`).
- **Этап 1.2 (2026-12-02, защита ПРО)**: гость — 3 демо-скана/неделю по хешу IP
  (`anon_usage`, fail-closed при сбое БД), лимит регистраций 3/IP/сутки
  (`signup_log`), всплесковые лимитеры на scan/auth/admin/barcode, удалён
  локальный тумблер PRO (isPro теперь только с сервера). Детали и таблица
  «дыра → защита» — в STAGE1_SETUP.md, раздел «Защита ПРО».
- **Этап 4 (2026-12-05, синхронизация дневника)**: дневник и план переносятся
  между устройствами через `/api/diary` (Bearer; таблица `diary_entries`,
  цель калорий в `users.kcal_target`). Модель — снапшоты: клиент после каждой
  правки (дебаунс 2,5 с) POST-ит полный список, при входе GET + слияние по
  `entry.id` (конфликт — по `updatedAt`). Локальный localStorage остаётся
  источником UX; гость при регистрации переносит записи в аккаунт.
  Проверка на проде: `node scripts/test-diary-prod.mjs` (10 тестов).
- **Лимит 12 функций (2026-12-07, деплой падал)**: на Hobby-плане Vercel —
  не больше 12 Serverless Functions, а каждый файл в `api/` считается
  функцией. Решение без смены публичных URL:
  - `api/auth-yandex-start.ts` + `api/auth-yandex-callback.ts` объединены в
    **`api/auth-yandex.ts`** (диспетчер `detectRoute`: `?route=` от rewrites →
    путь в `req.url` → `x-vercel-rewrite` → `?code` от Яндекса → по умолчанию
    start). Оба старых адреса работают через rewrites в `vercel.json`
    (`/api/auth-yandex-start` → `/api/auth-yandex?route=start` и т. д.);
    redirect_uri в приложении oauth.yandex.ru менять не нужно.
  - `api/pro-recipes-data.ts` (чистые данные, не эндпоинт) вынесен из api/:
    сначала в `lib/` с относительным импортом — деплой прошёл, но функция
    `/api/pro-recipe` упала с FUNCTION_INVOCATION_FAILED (рантайм Vercel не
    разрешает относительные импорты даже для чистых данных). Итог: тексты
    инлайнятся в `api/pro-recipe.ts` между маркерами
    `//<SYNC:pro-recipes-data>`; регенерация — `scripts/strip-pro-recipes.mjs`
    (пишет в блок), разовая миграция — `scripts/inline-pro-recipes-data.mjs`.
  - Итого функций ровно 12: account, admin, auth, auth-exchange, auth-yandex,
    barcode, diary, pay, pay-webhook, ping, pro-recipe, scan. Новые эндпоинты
    добавляй только парой к объединению, иначе деплой снова упадёт.
  - Robokassa не добавляет 13-ю функцию: `/api/pay-robokassa` и
    `/api/pay-robokassa-result` — rewrites на `api/pay.ts` и `api/pay-webhook.ts`.
    Клиент `/pro` вызывает `POST /api/pay-robokassa`. `/api/pay` ЮKassa на сервере
    остаётся для старых платежей. Витрину scanrecipe.ru выкладывают отдельно на GitHub Pages.

## Провайдеры распознавания (`server.mjs` и `api/scan.ts`)

Провайдер выбирается автоматически по наличию ключа (первый заданный побеждает):

| Приоритет | Переменные | Сервис | Доступность из РФ |
|---|---|---|---|
| 1 | `AI_BASE_URL` + `AI_API_KEY` + `AI_MODEL` | Любой OpenAI-совместимый (Groq, HuggingFace router, VseGPT, ProxyAPI…) | зависит от сервиса |
| 2 | `OPENROUTER_API_KEY` (+ `OPENROUTER_MODEL`) | OpenRouter, модель по умолчанию `nvidia/nemotron-3.5-super-vl:free` (gemma-*:free из РФ режет гео-блок Google) | сайт/API открыт без VPN |
| 3 | `GEMINI_API_KEY` (+ `GEMINI_MODEL`) | Gemini, модель по умолчанию `gemini-3.5-flash-lite` | только ключ из-за рубежа |

Примеры универсального слота:

```
# Groq (бесплатно, llama-4-scout видит картинки):
AI_BASE_URL=https://api.groq.com/openai/v1
AI_API_KEY=gsk_...
AI_MODEL=meta-llama/llama-4-scout-17b-16e-instruct

# HuggingFace Inference (бесплатные кредиты):
AI_BASE_URL=https://router.huggingface.co/v1
AI_API_KEY=hf_...
AI_MODEL=Qwen/Qwen2.5-VL-7B-Instruct
```

Без ключей `/api/scan` отвечает `501 no_provider` — приложение показывает демо-режим.

Модель: по умолчанию `gemini-3.5-flash-lite` (без «размышлений», исторически самая
щедрая бесплатная квота). Важно: `gemini-2.0-flash` Google выключил 01.06.2026 —
гайды с ним больше не работают. Более свежую модель (например `gemini-3.8-flash`)
можно задать переменной `GEMINI_MODEL`.

Квоты бесплатного тарифа (RPM/RPD) Google регулярно меняет: у Flash-моделей бывало
и ~20, и ~250, и ~1500 сканов/день. Точные цифры своего проекта — в AI Studio →
«View active rate limits». Ориентир: даже 250 сканов/день хватает на ~50 пользователей
при лимите Лайт 5 сканов/день.

## Распознавание фото на статических зеркалах (GitHub Pages)

GitHub Pages — чистая статика: POST на `/api/scan` там физически невозможен
(Nginx отдаёт `405 Method Not Allowed`). Клиент (`src/lib/scan-client.ts`)
это знает и действует цепочкой:

1. `POST /api/scan` с того же origin — работает на Vercel/Netlify, где есть функции;
2. `VITE_SCAN_API_URL` — адрес внешнего деплоя этого же API (CORS уже включён
   в `api/scan.ts` и `netlify/functions/scan.ts`, OPTIONS отвечает 204);
3. `VITE_OPENROUTER_KEY` — OpenRouter прямо из браузера (CORS у OpenRouter
   открыт). ⚠️ Ключ попадает в публичный бандл — годится только ключ с
   нулевым кредитным лимитом и бесплатными моделями;
4. ничего не задано → честный демо-скан (никаких «scan api 405» на экране).

### Как включить реальное распознавание на зеркалах

Вариант А (рекомендуется): поднять API рядом и указать его адрес.

```bash
# 1. Импортируй репозиторий в Vercel (или Netlify) и задай там env:
#    OPENROUTER_API_KEY=...   (или GEMINI_API_KEY=...)
# 2. Пересобери зеркала с адресом деплоя:
SCAN_API_URL=https://<проект>.vercel.app bash scripts/deploy-all.sh "scan api для зеркал"
```

Вариант Б (без сервера): ключ с нулевым лимитом прямо в бандл зеркал.

```bash
OPENROUTER_KEY=ror_nnnnnnnn OPENROUTER_MODEL=nvidia/nemotron-3.5-super-vl:free \
  bash scripts/deploy-all.sh "браузерное распознавание на зеркалах"
# ⚠️ ключ увидит любой, кто откроет бандл — держи лимит кредитов на нуле
```

Проверка: `curl -X OPTIONS -D - -o /dev/null https://<проект>.vercel.app/api/scan`
должна вернуть `204` и `access-control-allow-origin: *`.

## Шаги деплоя

0. Если проект уже импортирован в Vercel — опубликовать новую версию просто:
   `git add -A && git commit -m "update" && git push` — Vercel сам пересоберёт и выкатит.
1. Запушь проект в GitHub-репозиторий.
2. Vercel → Add New Project → импортируй репозиторий. Framework Preset подхватится автоматически (Vite), менять ничего не надо.
3. Settings → Environment Variables — добавь:
   - `GEMINI_API_KEY` = твой ключ Google AI Studio
   - (опционально) `SCAN_PROVIDER=gemini`, `GEMINI_MODEL=gemini-3.5-flash-lite`
4. Deploy. Готово: PWA на `*.vercel.app`, сканы — на бесплатном Gemini, штрих-коды — бесплатный Open Food Facts.

## Проверка после деплоя

- `https://<твой-проект>.vercel.app/api/barcode?code=3017620422003` → JSON с Nutella.
- Скан фото в приложении → список продуктов.

## Нюансы бесплатного тарифа Gemini

- Квоты пересчитываются Google время от времени; при 429 скан вернёт ошибку — клиент показывает «Не получилось распознать», можно повторить.
- На бесплатном тарифе Google может использовать запросы для улучшения моделей (фото продуктов — не персональные данные).
- Для EEA/UK-пользователей условия бесплатного тарифа ограничены — если аудитория Европа, понадобится платный тариф Gemini или другой провайдер.
- Hobby-план Vercel формально для некоммерческих проектов; когда пойдут деньги — Pro $20/мес или Cloudflare Pages/VPS.

## Платный тариф OpenRouter: как перестать ловить лимиты

На free-тарифе OpenRouter даёт **50 запросов/сутки** на всех бесплатных моделях
сразу (сканер + фолбэк-критик фото едят одну квоту — см. `scripts/natural-log.txt`).
Пополнение баланса меняет всё сразу, заводить второй аккаунт не нужно:

| Что даёт пополнение | Как включить |
| --- | --- |
| Лимит free-моделей растёт **50 → 1000 запросов/сутки** (порог $10 на балансе) | ничего, автоматически |
| Доступ к платным vision-моделям для сканера (точнее распознают) | в Vercel env добавить `OPENROUTER_MODEL=google/gemini-2.5-flash` (или другую) + Redeploy |
| Доступ к платному генератору фото **nano-banana** (`google/gemini-2.5-flash-image`) для конвейера «Натурал v7» | ничего — `scripts/natural-regen.mjs` сам видит платный тариф и ставит этот канал первым |

- Стоимость: скан блюда на `gemini-2.5-flash` ≈ $0.0002; кадр фото на
  `gemini-2.5-flash-image` ≈ $0.03–0.04 (вся база 260 фото ≈ $8–10, точечная
  переделка 10–20 блюд — центы).
- Проверка баланса: `curl -s https://openrouter.ai/api/v1/key -H "Authorization: Bearer <КЛЮЧ>" | jq .data.effective_budget`
- Ключ проекта лежит в `scripts/.env` (в `.gitignore`) и в Vercel Environment
  Variables; платный тариф не требует новых ключей — только пополнение баланса
  на openrouter.ai/credits.

## Локальная разработка

Всё работает как раньше: `npm run dev` поднимает те же эндпоинты внутри Vite.
Чтобы локально проверить Gemini — добавь в `.env.local`:

```
SCAN_PROVIDER=gemini
GEMINI_API_KEY=твой-ключ
```

## Вход через Яндекс (OAuth, этап 2)

Кнопка «Войти через Яндекс» в Профиле. Поток: `GET /api/auth-yandex-start` →
согласие на Яндексе → `GET /api/auth-yandex-callback` (обмен code → токен →
профиль → находит/создаёт пользователя по email) → одноразовый код (5 минут,
`oauth_handshake`) → `/auth/finish?code=…` → `POST /api/auth-exchange` →
обычный Bearer-токен. Сам токен в URL не светится; аккаунт по email, впервые
вошедший через Яндекс, — это тот же аккаунт (email — ключ); у новых
«яндексовых» аккаунтов пароля нет (случайный хеш) и пробный PRO 7 дней, как при обычной регистрации.

Подключение (10 минут):

1. oauth.yandex.ru → «Зарегистрировать новое приложение» → платформа
   **«Веб-сервисы»**, Redirect URI (точно до символа):
   `https://api.scanrecipe.ru/api/auth-yandex-callback`
2. Доступы: **Яндекс.Паспорт → email** (`login:email`) — больше ничего.
3. Скопировать ClientID и ClientSecret.
4. Vercel → Settings → Environment Variables → добавить (Production):
   - `YANDEX_CLIENT_ID` = ClientID
   - `YANDEX_CLIENT_SECRET` = ClientSecret
   - (опционально) `SITE_URL` = `https://scanrecipe.ru` (дефолт и так такой)
5. Redeploy. Проверка: открыть сайт → Профиль → «Войти через Яндекс».
   Функции сами поднимут таблицу `oauth_handshake` и колонку `users.provider`
   (см. SCHEMA_SQL в server/auth-core.ts — идемпотентно).

Если env не заданы — кнопка ведёт на понятную страницу «вход ещё
настраивается», ничего не ломается.

## Переезд фронтенда на Cloudflare Pages (+ ящик support@scanrecipe.ru)

Фронтенд сейчас на GitHub Pages (hopmyl.github.io, фолбэк через 404.html),
API остаётся на Vercel (api.scanrecipe.ru). Cloudflare Pages даёт SPA-фолбэк
со статусом 200 из коробки (`public/_redirects`), кеширование (`public/_headers`)
и почту домена (Email Routing). Шаги:

1. **Cloudflare → Pages → Create project → Connect to Git** → репозиторий проекта.
   - Framework preset: **Vite**; Build command: `npm run build`; Output: `dist`.
   - Variables: `NODE_VERSION=20`, `VITE_SCAN_API_URL=https://api.scanrecipe.ru/api/scan`
     (адрес API для зеркала — как у deploy-pages.sh; ключи распознавания НЕ переносить:
     сканер работает через api-домен).
2. Первый деплой → `https://<project>.pages.dev` — проверить каталог и скан.
3. **Домен**: Pages project → Custom domains → `scanrecipe.ru` (+ `www`, если нужен).
4. **DNS**: добавить сайт в Cloudflare (Free) → регистратор сменит NS на
   Cloudflare (время переключения — до нескольких часов, лучше не в пик).
   Записи:
   - `scanrecipe.ru` CNAME → `<project>.pages.dev` (Proxied; на apex CF сам делает flattening)
   - `www` CNAME → `<project>.pages.dev` (Proxied)
   - `api` CNAME → `cname.vercel-dns.com` (**DNS only / серое облако** — api остаётся на Vercel)
5. **Ящик support@scanrecipe.ru** (входящая почта с переадресацией, бесплатно):
   Cloudflare → Email → Email Routing → Enable → добавить целевой личный ящик
   (подтвердить письмо) → Create address: `support@scanrecipe.ru` → forwarding на личный.
   ⚠️ Email Routing — только приём/переадресация. Для ИСХОДЯЩИХ писем от имени
   support@ позже подключить Yandex 360 на домене (SPF/DKIM) — ЮKassa письма шлёт сама.
6. После стабильной проверки: GitHub Pages → Settings → Pages → None
   (репозиторий остаётся источником кода), файл `public/CNAME` удалить в
   следующем коммите. Откат = включить GH Pages обратно (файлы 404.html/CNAME
   сохранены до шага 6).

Крон-мониторинг и ТГ-инструменты живут на API/скриптах — переезд фронтенда их не трогает.
