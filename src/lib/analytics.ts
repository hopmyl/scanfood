/**
 * Яндекс Метрика (счётчик 114908696, metrika.yandex.ru).
 *
 * Сниппет счётчика подключён в index.html (<head>). init отправляет
 * первый просмотр автоматически (url: location.href передаётся в init),
 * поэтому ymHit вызываем только при смене маршрута внутри SPA
 * (App.tsx → ScrollToTop-эффект), первый рендер пропускаем.
 *
 * Цели (тип «Целевое событие», метод reachGoal) создаются в интерфейсе
 * Метрики: Цели → Добавить цель → Целевое событие, идентификатор = target:
 *   scan_start    — пользователь запустил распознавание фото
 *   scan_done     — распознавание успешно (нашли продукты на фото)
 *   register_done — успешная регистрация по email (AccountSection)
 *   pro_pay_click — клик по кнопке тарифа PRO (уход на Robokassa)
 *   diary_add     — блюдо записано в дневник (DishScreen / DiaryScreen)
 */

/** Номер счётчика Яндекс Метрики */
const YM_ID = 114908696;

/** ym(…) объявляется сниппетом в index.html до старта бандла */
declare global {
  interface Window {
    ym?: (...args: unknown[]) => void;
  }
}

/** Просмотр страницы (SPA-переход). Безопасно: если тег ещё не загрузился — молча пропускаем. */
export function ymHit(url: string): void {
  try {
    window.ym?.(YM_ID, 'hit', url);
  } catch {
    /* метрика не загрузилась (например, блокировщик) — не мешаем приложению */
  }
}

/** Целевое событие (reachGoal). Идентификатор должен совпадать с целью в Метрике. */
export function ymGoal(target: string): void {
  try {
    window.ym?.(YM_ID, 'reachGoal', target);
  } catch {
    /* как ymHit — не мешаем приложению */
  }
}
