# Robokassa + чеки самозанятого (НПД)

## Зачем

ЮKassa принимает оплату, но **не шлёт авточеки в «Мой налог»** для НПД.
Для самозанятых подходит **Robokassa → Робочеки СМЗ**: после оплаты чек
регистрируется в ФНС и уходит покупателю на email.

## Статус на 2026-12-25

- Магазин «СканРецепт» в кабинете: **Активный**.
- Фискализация: **Робочеки СМЗ**.
- Клиент `/pro` вызывает `POST /api/pay-robokassa`. Живой scanrecipe.ru обновится только после выкладки витрины GitHub Pages.
- `/api/pay` и вебхук ЮKassa на сервере сохранены. Старые платежи ЮKassa ими по-прежнему закрываются.
- Success URL и Fail URL в кабинете Robokassa: GET на `https://scanrecipe.ru/pro`. Result URL остаётся POST.

## Что уже есть в коде

Отдельные URL, без новой serverless-функции (лимит Vercel Hobby — 12):

- `POST /api/pay-robokassa` → rewrite на `/api/pay?route=robokassa`
- `GET|POST /api/pay-robokassa-result` → rewrite на `/api/pay-webhook?route=robokassa`

Создание платежа передаёт подписанный `Receipt`:

- номенклатура тарифа (`items[].name`, `quantity`, `sum`);
- `tax: none` (НПД, без НДС);
- `payment_object: service`, `payment_method: full_payment`;
- `Email` покупателя из аккаунта — на него Робочеки СМЗ шлёт чек;
- `sno` не передаётся: в официальном списке нет НПД, режим берётся из кабинета.

ResultURL проверяет подпись Password#2, сверяет сумму и Shp_uid/Shp_product, идемпотентно включает тот же тариф, что и вебхук ЮKassa, и отвечает текстом `OK{InvId}`.

Если `ROBOKASSA_LOGIN`, `ROBOKASSA_PASSWORD1` или `ROBOKASSA_PASSWORD2` не заданы, `/api/pay-robokassa` отвечает 503. `/api/pay` и `/api/pay-webhook` продолжают работать с ЮKassa.

Проверка подписи локально: `npm run test:robokassa`.

## Env Vercel (значения в git не класть)

- `ROBOKASSA_LOGIN`
- `ROBOKASSA_PASSWORD1`
- `ROBOKASSA_PASSWORD2`
- `ROBOKASSA_HASH` — `md5` или `sha256`, как в технических настройках магазина; если пусто, используется `md5`
- `ROBOKASSA_IS_TEST` — `1` только для тестовых платежей; тогда в Password#1/#2 нужны **тестовые** пароли кабинета

## URL для кабинета Robokassa

Технические настройки магазина «СканРецепт»:

- Result URL: `https://api.scanrecipe.ru/api/pay-robokassa-result`
- Success URL: `https://scanrecipe.ru/pro?pay=done`
- Fail URL: `https://scanrecipe.ru/pro`
- Метод Result URL: POST (обработчик принимает и GET)
- Метод Success URL и Fail URL: GET
- Алгоритм хеша: тот же, что в `ROBOKASSA_HASH`

## После переключения клиента

1. Слить PR с клиентом.
2. Выложить витрину scanrecipe.ru на GitHub Pages (`hopmyl/hopmyl.github.io`). Слияние в `hopmyl/scanfood` само витрину не публикует.
3. API Vercel уже отдаёт `/api/pay-robokassa`. Секреты Vercel этот клиентский PR не меняет.
4. Новые оплаты идут через Robokassa, чек НПД через Робочеки СМЗ. Старые оплаты ЮKassa закрывать вручную, если чек ещё не выдан.
