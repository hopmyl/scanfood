-- Схема этапа 1 «Аккаунты + квоты» (Postgres / Vercel Postgres / Neon).
-- Идемпотентна: можно запускать повторно (CREATE TABLE IF NOT EXISTS).
-- Применение: node scripts/db-setup.mjs  (читает DATABASE_URL из env или scripts/.env)

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  password_salt text NOT NULL,
  plan          text NOT NULL DEFAULT 'lite'
                CHECK (plan IN ('lite', 'pro', 'family')),
  quota_override integer,
  is_blocked    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  plan_updated_at timestamptz NOT NULL DEFAULT now(),
  trial_ends_at timestamptz
);

-- Миграции существующих баз (идемпотентно): пробный ПРО (этап 1.1) —
-- при регистрации now+7 дней; пока активен, аккаунт получает лимиты PRO.
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

-- Одна строка на (пользователь, неделя): новая неделя = новая строка,
-- счётчик обнуляется сам без кронов. week_start = понедельник 00:00 МСК.
CREATE TABLE IF NOT EXISTS scan_usage (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  count      integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, week_start)
);

-- Журнал действий админки (аудит смен тарифов/блокировок)
CREATE TABLE IF NOT EXISTS admin_log (
  id         bigserial PRIMARY KEY,
  action     text NOT NULL,
  target     uuid,
  detail     jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Этап 1.2 «Защита» (идемпотентно; те же таблицы сам поднимает ensureSchema):
-- anon_usage — гостевая демо-квота (3 скана в неделю) по HMAC-хешу IP;
-- сырые IP не хранятся. Окно той же недели, что у тарифов (Пн 00:00 МСК).
CREATE TABLE IF NOT EXISTS anon_usage (
  ip_hash    text NOT NULL,
  week_start date NOT NULL,
  count      integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ip_hash, week_start)
);

-- signup_log — антифарм пробных ПРО: не больше 3 регистраций в сутки
-- с одного адреса (иначе «новый email = ещё неделя PRO» без границ).
CREATE TABLE IF NOT EXISTS signup_log (
  id         bigserial PRIMARY KEY,
  ip_hash    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS signup_log_ip_time_idx ON signup_log (ip_hash, created_at);

-- Блокировка аккаунта после серии неверных паролей (8 неудач подряд —
-- вход закрыт на 15 минут; счётчик в БД, поэтому serverless не мешает).
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_count integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_until timestamptz;

-- Счётчик неверных паролей админки по IP (в БД, не в памяти инстанса).
CREATE TABLE IF NOT EXISTS admin_guard (
  ip_hash text PRIMARY KEY,
  failed  integer NOT NULL DEFAULT 0,
  last_at timestamptz NOT NULL DEFAULT now()
);
