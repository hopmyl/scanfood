# Этап 1: аккаунты, админка, серверные квоты — настройка на Vercel

Код готов и закоммичен. Чтобы квоты и аккаунты заработали на проде, нужны 4
действия в Vercel (все бесплатные) и один локальный запуск скрипта. Код
написан так, что без этих шагов ничего не ломается: сканер работает как
раньше, функции auth отвечают `503 db_not_configured`.

## Что где лежит

| Файл | Роль |
|---|---|
| `server/auth-core.ts` | Каноник логики: scrypt-пароли, HMAC-токены, окно «Пн 00:00 МСК», тарифы, пробный ПРО |
| `api/auth.ts` | `POST /api/auth` (register/login), `GET /api/auth` (профиль по Bearer); регистрация ставит пробный ПРО на 7 дней |
| `api/scan.ts` | Сканер + списание недельной квоты по ЭФФЕКТИВНОМУ тарифу; 429 `{error:'quota'}` при исчерпании |
| `api/admin.ts` | Панель: `GET /admin` (HTML) и `POST /api/admin` (list / set_plan / set_quota / set_blocked / set_trial) |
| `db/schema.sql` | `users`, `scan_usage`, `admin_log` — идемпотентно |
| `scripts/db-setup.mjs` | Применяет схему (`--check` — только проверить) |
| `scripts/apply-sync.mjs` | Разносит каноник из auth-core в api-файлы (перед коммитом) |
| `scripts/check-api-sync.mjs` | Сверка SYNC-блоков дубликатов с каноником |
| `scripts/test-stage1.mjs` | 23 теста логики (токены, окна, квоты, пробный ПРО) |
| `src/lib/auth-client.ts`, `src/store/useAuthStore.ts` | Клиент аккаунтов |
| `src/components/AccountSection.tsx` | Блок «Аккаунт» в Профиле |
| `scripts/.env` | Локальные секреты (в git не попадает) |

Квоты: **Лайт 1 / PRO 5 / Семья 25 сканов в неделю на аккаунт**, окно —
понедельник 00:00 МСК (строка в `scan_usage` создаётся на новую неделю сама,
сброс не требует крона). Анонимные сканы пока не лимитируются (лимит по IP —
этап 4). Списание — после УСПЕШНОГО скана.

## Пробный ПРО при регистрации (этап 1.1, добавлено 2026-12-02)

При регистрации в `users.trial_ends_at` пишется **now + 7 дней** — неделю
аккаунт работает с лимитами PRO (5 сканов/нед), чтобы пользователь увидел все
возможности до оформления подписки. Затем автоматически возвращается к
сохранённому тарифу (Лайт) — БЕЗ кронов: факт пробного вычисляется на лету
из `trial_ends_at` при каждом запросе. Платные PRO/Семья пробный не трогает.

- Квота при пробном — по ЭФФЕКТИВНОМУ тарифу (`effectivePlan` в auth-core).
- Клиент получает `quota.trial = {active, endsAt, daysLeft}` и показывает
  бейдж «PRO · пробный», баннер «активен до …» и пометку в экране квоты 429.
- Админка: колонка «Пробный ПРО» (до …, N дн), кнопки **+7д** (продлить/назначить,
  считается от более поздней из «текущий конец, сейчас») и **снять**
  (действие `set_trial` с `days: 0`). Тариф в селекте — базовый; рядом
  «факт: …» — эффективный с учётом пробного.
- Миграция: `ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz`
  уже в `db/schema.sql` и `SCHEMA_SQL` — повторный `db-setup` безопасен.
- Известное ограничение этапа 1: email не верифицируется, поэтому
  «новый email = новый пробный». Жёсткая привязка к устройству/IP — этап 4;
  после этапа 2 (оплата) пробный остаётся маркетинговым входом в подписку.
- Тесты: `node scripts/test-stage1.mjs` — 23 теста (8 новых — про пробный).
- Каноник разнесён по api-файлам: `node scripts/apply-sync.mjs` (новый
  инструмент) + контроль `node scripts/check-api-sync.mjs`.

## Шаги владельца (один раз, ~10 минут)

1. **База.** Vercel → проект `scanfood-lac` → вкладка **Storage** →
   **Create Database → Postgres** (Neon, бесплатный Hobby). Имя, например,
   `scanrecipe-db`, регион — ближайший к РФ (Frankfurt). После создания
   `DATABASE_URL` появится в Environment Variables проекта автоматически.

2. **Секреты.** Settings → Environment Variables, для Production и Preview:
   - `SESSION_SECRET` = значение из `scripts/.env` (48 символов) — ключ
     подписи токенов. Смена этого ключа «выходит» всех пользователей.
   - `ADMIN_PASSWORD` = значение из `scripts/.env` — пароль панели `/admin`.

3. **Схема.** Скопируй `DATABASE_URL` (Vercel → Storage → Postgres →
   `.env.local` сниппет) в локальный `scripts/.env`, затем:
   ```bash
   npm install                 # если ещё не ставил: появится пакет postgres
   node scripts/db-setup.mjs   # создаст users, scan_usage, admin_log
   ```
   Секреты из `scripts/.env` в git не попадают (строка в `.gitignore`).

4. **Деплой API.** `git push origin main` → Vercel соберёт и выкатит
   (functions: `api/*.ts`, домен `api.scanrecipe.ru` уже привязан).

## Смоук-тесты после деплоя

```bash
API=https://api.scanrecipe.ru

# жив ли API
curl -s $API/api/ping | head -c 200; echo

# регистрация (подставь тестовый email/пароль) — ответ содержит
# quota.plan='pro', quota.trial.active=true, daysLeft≈7: пробный работает
curl -s -X POST $API/api/auth -H 'Content-Type: application/json' \
  -d '{"action":"register","email":"test@example.com","password":"пароль123"}'; echo

# профиль по токену из ответа (из field .token)
TOKEN=...; curl -s $API/api/auth -H "Authorization: Bearer $TOKEN"; echo

# админка: список юзеров (в строках — trial, trial_active, eff_plan)
curl -s -X POST $API/api/admin -H 'Content-Type: application/json' \
  -H "x-admin-password: <ADMIN_PASSWORD>" -d '{"action":"list"}'; echo

# продлить пробный на 7 дней (0 — снять)
curl -s -X POST $API/api/admin -H 'Content-Type: application/json' \
  -H "x-admin-password: <ADMIN_PASSWORD>" \
  -d '{"action":"set_trial","user_id":"<uuid>","days":7}'; echo
```

Панель админа: **https://api.scanrecipe.ru/admin** (или `/admin/`). Вводишь
`ADMIN_PASSWORD` → «Запомнить пароль» → «Загрузить». Умеет: список юзеров
(использование за текущую неделю, пробный ПРО и факт-тариф), смена тарифа,
персональный оверрайд квоты (пустое поле = лимит по тарифу), продление/снятие
пробного ПРО (+7д / снять), блокировка пользователя.

Проверка квоты на живом сканере: войти в Профиле → сканером набрать лимит
тарифа → следующий скан должен показать банер «Недельный лимит…» вместо
распознавания, а после смены тарифа в админке лимит сразу расширится.

## Откат и безопасность

- Нет `DATABASE_URL` или `SESSION_SECRET` → сканер НЕ блокируется (мягкая
  деградация), auth-эндпоинты отвечают 503. Откат = `git revert` коммита
  этапа 1, пересборка.
- Токены stateless (HMAC, 30 дней): смена `SESSION_SECRET` инвалидирует все
  сразу; «Выйти» на клиенте просто удаляет токен.
- Пароль хранится как scrypt(N=16384)+случайная соль; пароль админки — только
  в env Vercel, в бандл сайта не попадает; сравнение — постоянновременное.
- CORS: `Authorization` добавлен в Allow-Headers scan/auth-эндпоинтов.
