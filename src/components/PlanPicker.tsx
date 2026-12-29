import { useMemo, useState } from 'react';
import { CalendarPlus, Check, ShoppingCart, X } from 'lucide-react';
import type { Dish } from '../data/dishes';
import type { MealSlot } from '../store/useAppStore';
import { coveredBy, useFreshPantry } from '../lib/match';
import { useAppStore } from '../store/useAppStore';
import { cn, formatIngredientAmount, isoInDays } from '../lib/utils';

const MEAL_LABELS: Record<MealSlot, string> = {
  breakfast: 'Завтрак',
  lunch: 'Обед',
  dinner: 'Ужин',
  snack: 'Перекус',
};

/** Приём пищи по текущему часу — предвыбор в пикере (как в планере Дневника) */
function nextMealSlot(): MealSlot {
  const h = new Date().getHours();
  if (h < 11) return 'breakfast';
  if (h < 16) return 'lunch';
  if (h < 22) return 'dinner';
  return 'snack';
}

interface DayOption {
  offset: number;
  label: string;
  sub: string;
}

/** «сегодня / завтра / дата из ближайших 7 дней» — 7 дней, включая сегодня */
function dayOptions(): DayOption[] {
  const out: DayOption[] = [];
  for (let offset = 0; offset < 7; offset++) {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const wd = new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(d);
    out.push({
      offset,
      label: offset === 0 ? 'Сегодня' : offset === 1 ? 'Завтра' : wd,
      sub: `${d.getDate()}.${d.getMonth() + 1}`,
    });
  }
  return out;
}

/**
 * Компактный выбор при добавлении блюда в план (запрос владельца 2026-12-06):
 * день (сегодня/завтра/ближайшие 7 дней) + приём пищи + чекбокс «недостающие
 * продукты — в Покупки» (по умолчанию включён). Запись создаётся в планере
 * дневника (kind: 'planned') и уезжает на сервер обычной синхронизацией.
 *
 * У PRO-блюд без подписки текстов ингредиентов на клиенте нет — чекбокс
 * Покупок в этом случае скрывается.
 */
export default function PlanPicker({
  dish,
  onClose,
  portions = 1,
  scale = 1,
}: {
  dish: Dish;
  onClose: () => void;
  /** Текущие порции со страницы блюда — для подписи в Покупках */
  portions?: number;
  /** Множитель относительно базового рецепта (Борщ: 6 порций => scale 1 при 6) */
  scale?: number;
}) {
  const addDiaryEntry = useAppStore((s) => s.addDiaryEntry);
  const addToShoppingList = useAppStore((s) => s.addToShoppingList);
  const pantry = useFreshPantry();
  const shoppingList = useAppStore((s) => s.shoppingList);

  const days = useMemo(() => dayOptions(), []);
  const [dayOffset, setDayOffset] = useState(0);
  const [meal, setMeal] = useState<MealSlot>(nextMealSlot);
  /** Пустые ingredients (PRO без подписки) — в Покупки добавить нечего */
  const hasIngredients = dish.ingredients.length > 0;
  const [toShopping, setToShopping] = useState(true);
  const [added, setAdded] = useState(false);

  /** Считаем только то, что реально добавится: уже лежащее в Покупках не дублируется */
  const { missingCount, listedCount } = useMemo(() => {
    if (!hasIngredients) return { missingCount: 0, listedCount: 0 };
    const listed = new Set(shoppingList.map((i) => i.name.toLowerCase()));
    const missing = dish.ingredients.filter((i) => !coveredBy(i.name, pantry));
    const fresh = missing.filter((i) => !listed.has(i.name.toLowerCase())).length;
    return { missingCount: fresh, listedCount: missing.length - fresh };
  }, [dish, pantry, shoppingList, hasIngredients]);

  const confirm = () => {
    if (dish.tier === 'pro' && !useAppStore.getState().userProfile.isPro) return;
    const date = isoInDays(dayOffset);
    addDiaryEntry({
      date,
      meal,
      kind: 'planned',
      dishId: dish.id,
      name: dish.nameRu,
      kcal: dish.kcal,
      p: dish.bju.p,
      f: dish.bju.f,
      c: dish.bju.c,
    });
    if (toShopping && hasIngredients) {
      const items = dish.ingredients
        .filter((i) => !coveredBy(i.name, pantry))
        .map((i) => ({
          name: i.name,
          qty: formatIngredientAmount(i, scale) || undefined,
          dishId: dish.id,
        }));
      if (items.length > 0) addToShoppingList(items);
    }
    setAdded(true);
    window.setTimeout(onClose, 650);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 pb-24 sm:items-center sm:pb-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`В план: ${dish.nameRu}`}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
        className="w-full max-w-sm rounded-3xl border border-line bg-card p-4 shadow-xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-ink">В план</h3>
            <p className="mt-0.5 truncate text-xs text-ink-2">{dish.nameRu}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-card text-ink-2 transition-colors hover:text-ink"
          >
            <X size={15} />
          </button>
        </div>

        {/* День: сегодня / завтра / ближайшие 7 дней */}
        <p className="mt-3 mb-1.5 text-[11px] font-bold tracking-wide text-ink-3 uppercase">День</p>
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {days.map((d) => (
            <button
              key={d.offset}
              type="button"
              onClick={() => setDayOffset(d.offset)}
              aria-pressed={dayOffset === d.offset}
              className={cn(
                'flex shrink-0 flex-col items-center rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors',
                dayOffset === d.offset
                  ? 'border-accent bg-accent-soft text-accent-ink'
                  : 'border-line bg-soft text-ink-2 hover:text-ink',
              )}
            >
              <span>{d.label}</span>
              <span className="text-[10px] font-medium tabular-nums opacity-70">{d.sub}</span>
            </button>
          ))}
        </div>

        {/* Приём пищи */}
        <p className="mt-3 mb-1.5 text-[11px] font-bold tracking-wide text-ink-3 uppercase">Приём пищи</p>
        <div className="grid grid-cols-4 gap-1.5">
          {(Object.entries(MEAL_LABELS) as Array<[MealSlot, string]>).map(([slot, label]) => (
            <button
              key={slot}
              type="button"
              onClick={() => setMeal(slot)}
              aria-pressed={meal === slot}
              className={cn(
                'rounded-xl border px-1 py-2 text-xs font-semibold transition-colors',
                meal === slot
                  ? 'border-accent bg-accent-soft text-accent-ink'
                  : 'border-line bg-soft text-ink-2 hover:text-ink',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Недостающие продукты — в Покупки (только когда ингредиенты известны) */}
        {hasIngredients && (
          <button
            type="button"
            onClick={() => setToShopping((v) => !v)}
            aria-pressed={toShopping}
            className="mt-3 flex w-full items-center gap-2.5 rounded-xl border border-line bg-soft/60 px-3 py-2.5 text-left transition-colors hover:border-ink-3/50"
          >
            <span
              className={cn(
                'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors',
                toShopping ? 'border-accent bg-accent text-on-accent' : 'border-line bg-card',
              )}
            >
              {toShopping && <Check size={13} strokeWidth={3} />}
            </span>
            <span className="min-w-0 text-sm text-ink">
              Добавить недостающие продукты в Покупки
              <span className="block text-[11px] text-ink-2 tabular-nums">
                {missingCount > 0
                  ? `не хватает ${missingCount} — добавятся с количеством на ${portions} порц.${listedCount > 0 ? ` · уже в списке: ${listedCount}` : ''}`
                  : listedCount > 0
                    ? 'всё недостающее уже в списке покупок'
                    : 'всё есть в запасах'}
              </span>
            </span>
            <ShoppingCart size={15} className="ml-auto shrink-0 text-ink-3" />
          </button>
        )}

        <button
          type="button"
          onClick={confirm}
          className={cn(
            'mt-3.5 flex w-full items-center justify-center gap-2 rounded-2xl py-3 text-sm font-semibold text-on-accent transition-colors',
            added ? 'bg-good' : 'bg-accent hover:bg-accent-strong',
          )}
        >
          {added ? <Check size={16} strokeWidth={3} /> : <CalendarPlus size={16} />}
          {added ? 'Добавлено в план' : 'Добавить в план'}
        </button>
      </div>
    </div>
  );
}
