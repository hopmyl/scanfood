# Дзен: автопубликация СканРецепт

## Коротко

Публичного **publisher API** и токена «просто вставить в Secrets» у Дзена **нет**.  
Официальные пути:

| Путь | Что делает | Нужны ли GitHub Secrets |
|------|------------|-------------------------|
| **A. Telegram → Дзен** (`@zen_sync_bot`) | Зеркалит посты из `@scanrecipe` | Нет (уже есть `TG_*`) |
| **B. RSS сайта** (`/dzen-feed.xml`) | Статьи из рецепта дня в канал/черновики | `PAGES_DEPLOY_TOKEN` (опционально, для live без Windows-деплоя) |

Черновики `dzenNote` по-прежнему пишутся в `scripts/tg-drafts/<дата>.md` через `tg-content.mjs`.

---

## Путь A - кросспостинг Telegram (самый быстрый старт)

Уже работает автопост в `@scanrecipe` (workflow `tg-daily.yml`).

В Студии Дзена:

1. Настройки → **Кросспостинг** → Telegram → «Получить код доступа».
2. В Telegram открыть [@zen_sync_bot](https://t.me/zen_sync_bot), отправить код.
3. Сделать бота **админом** канала `@scanrecipe`, команда `/sync`, прислать ссылку на канал.
4. Режим: **автоматический**.

Ограничения Дзена: заголовок = первое предложение (до 140 символов); опросы/кружки не уезжают; утренний слот с фото уедет как статья/пост.  
Обложка статьи берётся из первой картинки Telegram-поста. Дневной слот («Разбор функции», «Совет дня», «Как пользоваться») уходит с `public/dzen-day-cover.jpg`, логотипом с колпаком. Текстовый пост без картинки Дзен показывает серой карточкой.  
Стиль TG: без длинного тире (—) - то же правило, что для канала.

---

## Путь B - RSS (статьи «рецепт дня»)

Скрипт: `node scripts/dzen-publish.mjs`  
Лента: `public/dzen-feed.xml` → после деплоя зеркала **https://scanrecipe.ru/dzen-feed.xml**  
CI: `.github/workflows/dzen-daily.yml` (10:45 МСК + `workflow_dispatch`).

### Режимы

- `draft` (по умолчанию) - в item стоит `native-draft` (черновик в Студии).
- `publish` - без `native-draft`, материал уходит на канал.

Задать: флаг `--mode`, env `DZEN_PUBLISH_MODE`, либо Actions variable `DZEN_PUBLISH_MODE`.

Первая заявка в Дзене: в ленте лучше **≥10** материалов (`--items 10`, так и по умолчанию).

### Что сделать Дмитрию в Студии

1. Канал Дзена, **≥10 подписчиков** (требование площадки для «Свой сайт»).
2. Студия → Настройки → **Свой сайт** → добавить `scanrecipe.ru`, подтвердить права (HTML-файл или метатег).
3. «Настроить трансляцию материалов сайта в Дзен» → URL:

   `https://scanrecipe.ru/dzen-feed.xml`

4. Дождаться проверки ленты. При отказе - правим разметку/контент и подаём снова (см. [справку](https://dzen.ru/help/ru/website/site-to-channel.html)).

Материалы в ленте ведут на `https://scanrecipe.ru/dish/<id>` (страницы каталога). Категории: `format-article`, `blogs_only`.

### GitHub Secrets / Variables (имена только)

| Имя | Тип | Зачем |
|-----|-----|--------|
| `PAGES_DEPLOY_TOKEN` | Secret | Classic PAT с правом push в `hopmyl/hopmyl.github.io`, чтобы Actions обновлял `dzen-feed.xml` на live без полного деплоя. **Не** invent / не вставлять в чат. |
| `DZEN_PUBLISH_MODE` | Variable | `draft` или `publish` |
| `DZEN_FEED_ITEMS` | Variable | Размер окна ленты (default `10`) |

Без `PAGES_DEPLOY_TOKEN`: CI всё равно обновляет `public/dzen-feed.xml` в `hopmyl/scanfood`; на `scanrecipe.ru` файл попадёт при следующем `scripts/deploy-pages.sh` / Windows-деплое.

**Не нужны:** выдуманные `DZEN_API_TOKEN` / `DZEN_OAUTH` - такого официального секрета нет.

Уже используемые для TG (путь A): `TG_BOT_TOKEN`, `TG_CHANNEL`.

---

## Локально

```bash
node scripts/dzen-publish.mjs --dry-run
node scripts/dzen-publish.mjs --items 10 --mode draft
node scripts/tg-content.mjs          # пак с блоком «Для владельца - Дзен»
```

---

## Что заблокировано

Прямой POST «создать публикацию» в API Дзена по токену - **недоступен** (нет публичной документации и ключа).  
Пока не подключены путь A и/или B в Студии, автоматической выкладки в кабинет Дзена не будет - только черновики в паке и файл ленты в репо.
