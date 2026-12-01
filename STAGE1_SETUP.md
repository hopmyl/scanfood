# Этап 1: аккаунты, админка, серверные квоты — настройка на Vercel

Код готов и закоммичен. Чтобы квоты и аккаунты заработали на проде, нужны 4
действия в Vercel (все бесплатные) и один локальный запуск скрипта. Код
написан так, что без этих шагов ничего не ломается: сканер работает как
раньше, функции auth отвечают `503 db_not_configured`.

## Что где лежит

| Файл | Роль |
|---|---|
| `server/auth-core.ts` | Каноник логики: scrypt-пароли, HMAC-токены, окно «Пн 00:00 МСК», тарифы |
| `api/auth.ts` | `POST /api/auth` (register/login), `GET /api/auth` (профиль по Bearer) |
| `api/scan.ts` | Сканер + списание недельной квоты; 429 `{error:'quota'}` при исчерпании |
| `api/admin.ts` | Панель: `GET /admin` (HTML) и `POST /api/admin` (list / set_plan / set_quota / set_blocked) |
| `db/schema.sql` | `users`, `scan_usage`, `admin_log` — идемпотентно |
| `scripts/db-setup.mjs` | Применяет схему (`--check` — только проверить) |
| `scripts/check-api-sync.mjs` | Сверка SYNC-блоков дубликатов с каноником |
| `scripts/test-stage1.mjs` | 15 тестов логики (токены, окна, квоты) |
| `src/lib/auth-client.ts`, `src/store/useAuthStore.ts` | Клиент аккаунтов |
| `src/components/AccountSection.tsx` | Блок «Аккаунт» в Профиле |
| `scripts/.env` | Локальные секреты (в git не попадает) |

Квоты: **Лайт 1 / PRO 5 / Семья 25 сканов в неделю на аккаунт**, окно —
понедельник 00:00 МСК (строка в `scan_usage` создаётся на новую неделю сама,
сброс не требует крона). Анонимные сканы пока не лимитируются (лимит по IP —
этап 4). Списание — после УСПЕШНОГО скана.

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

# регистрация (подставь тестовый email/пароль)
curl -s -X POST $API/api/auth -H 'Content-Type: application/json' \
  -d '{"action":"register","email":"test@example.com","password":"пароль123"}'; echo

# профиль по токену из ответа (из field .token)
TOKEN=...; curl -s $API/api/auth -H "Authorization: Bearer $TOKEN"; echo

# админка: список юзеров
curl -s -X POST $API/api/admin -H 'Content-Type: application/json' \
  -H "x-admin-password: <ADMIN_PASSWORD>" -d '{"action":"list"}'; echo
```

Панель админа: **https://api.scanrecipe.ru/admin** (или `/admin/`). Вводишь
`ADMIN_PASSWORD` → «Запомнить пароль» → «Загрузить». Умеет: список юзеров
(использование за текущую неделю), смена тарифа, персональный оверрайд квоты
(пустое поле = лимит по тарифу), блокировка пользователя.

Проверка квоты на живом сканере: войти в Профиле → сканer'ом набрать лимит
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
