import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChefHat, Clock, Crown, Heart, Plus } from 'lucide-react';
import type { Dish } from '../data/dishes';
import type { MealSlot } from '../store/useAppStore';
import { canCookFrom } from '../lib/match';
import { useAppStore } from '../store/useAppStore';
import { cn, dishImgUrl, dishImgJpgUrl, isoInDays } from '../lib/utils';

/** Ближайший приём пищи — куда попадёт «+ В план» (как в планере Дневника) */
function nextMealSlot(): MealSlot {
  const h = new Date().getHours();
  if (h < 11) return 'breakfast';
  if (h < 16) return 'lunch';
  if (h < 22) return 'dinner';
  return 'snack';
}

/**
 * Одна строка метаданных блюда — «25 мин · 6 ингр. · ~480 ккал».
 * Табличные цифры, чтобы числа не «плясали» между карточками.
 */
export function dishMetaLine(dish: Dish): string {
  const parts: string[] = [];
  if (dish.timeMin !== undefined) parts.push(`${dish.timeMin} мин`);
  parts.push(`${dish.ingredients.length} ингр.`);
  parts.push(`~${dish.kcal} ккал`);
  return parts.join(' · ');
}

/**
 * Фото блюда с graceful-fallback: webp → jpg → нейтральная заглушка с иконкой.
 * Пока грузится — спокойный скелетон (без «мигания» пустотой).
 *
 * Баг-репорт 2026-12-05 №1: часть карточек оставалась серыми заглушками до
 * переключения «Сетка / Список». Причины и леч:
 *  1) гонка кэшированной картинки: браузер может завершить загрузку из кэша
 *     раньше, чем React навесит onLoad → скелетон не снимался. Лечится
 *     проверкой img.complete в ref-колбэке;
 *  2) первые карточки (видимая часть первого экрана) теперь грузятся
 *     eagerly с высоким приоритетом (fetchPriority=high), остальные — lazy.
 */
export function DishImage({
  dish,
  className,
  eager = false,
}: {
  dish: Dish;
  className?: string;
  /** Выше первого экрана: грузим сразу, с высоким приоритетом (без lazy) */
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // 0 — webp, 1 — фолбэк на исходный jpg (если webp ещё не сгенён), 2 — заглушка
  const [attempt, setAttempt] = useState<0 | 1>(0);

  /** Кэшированные картинки грузятся синхронно — событие onLoad уже прошло,
   *  поэтому проверяем complete/naturalWidth в момент вставки узла */
  const imgRef = (el: HTMLImageElement | null) => {
    if (el && el.complete && el.naturalWidth > 0) setLoaded(true);
  };

  if (failed) {
    return (
      <div
        className={cn('flex items-center justify-center bg-soft', className)}
        role="img"
        aria-label={dish.nameRu}
      >
        <ChefHat size={28} className="text-ink-3" aria-hidden />
      </div>
    );
  }

  return (
    <span className={cn('relative block overflow-hidden bg-soft', className)}>
      {!loaded && <span aria-hidden className="skeleton-wave absolute inset-0" />}
      <img
        ref={imgRef}
        src={attempt === 0 ? dishImgUrl(dish.image) : dishImgJpgUrl(dish.image)}
        alt={dish.nameRu}
        loading={eager ? 'eager' : 'lazy'}
        fetchPriority={eager ? 'high' : 'auto'}
        decoding={eager ? 'sync' : 'async'}
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (attempt === 0) {
            setAttempt(1); // webp нет — пробуем исходный jpg
          } else {
            setFailed(true);
          }
        }}
        className={cn(
          'h-full w-full object-cover transition-opacity duration-300',
          loaded ? 'opacity-100' : 'opacity-0',
        )}
      />
    </span>
  );
}

/** Кнопка «+ В план»: записывает блюдо в планер на ближайший приём пищи */
function useAddToPlan(dish: Dish) {
  const addDiaryEntry = useAppStore((s) => s.addDiaryEntry);
  const [planned, setPlanned] = useState(false);
  const addToPlan = () => {
    addDiaryEntry({
      date: isoInDays(0),
      meal: nextMealSlot(),
      kind: 'planned',
      dishId: dish.id,
      name: dish.nameRu,
      kcal: dish.kcal,
      p: dish.bju.p,
      f: dish.bju.f,
      c: dish.bju.c,
    });
    setPlanned(true);
    window.setTimeout(() => setPlanned(false), 2400);
  };
  return { planned, addToPlan };
}

/** Сердечко избранного (общая для сетки и списка) */
function FavButton({ dish, className }: { dish: Dish; className?: string }) {
  const isFav = useAppStore((s) => s.favorites.includes(dish.id));
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  return (
    <button
      type="button"
      aria-label={isFav ? 'Убрать из избранного' : 'Добавить в избранное'}
      aria-pressed={isFav}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleFavorite(dish.id);
      }}
      className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-card text-ink-3 transition-colors hover:border-ink-3 hover:text-ink',
        isFav && 'border-transparent bg-pro/10 text-pro hover:text-pro',
        className,
      )}
    >
      <Heart size={15} className={cn(isFav && 'fill-current')} />
    </button>
  );
}

/** Кнопка «+ В план» (общая для сетки и списка) */
export function PlanButton({ dish, compact }: { dish: Dish; compact?: boolean }) {
  const { planned, addToPlan } = useAddToPlan(dish);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        addToPlan();
      }}
      aria-label={planned ? 'Добавлено в план' : 'Добавить в план на сегодня'}
      className={cn(
        'flex shrink-0 items-center justify-center gap-1 rounded-full border font-semibold whitespace-nowrap transition-colors',
        compact ? 'h-8 px-2.5 text-xs' : 'h-8 flex-1 px-2 text-xs',
        planned
          ? 'border-transparent bg-good/10 text-good'
          : 'border-line bg-card text-ink hover:border-accent hover:text-accent-ink',
      )}
    >
      {planned ? <Check size={13} strokeWidth={3} /> : <Plus size={13} strokeWidth={2.6} />}
      {planned ? 'В плане' : 'В план'}
    </button>
  );
}

/** Карточка в режиме «Сетка»: фото 16:10 · имя · строка метаданных · В план + избранное */
export default function DishCard({ dish, eager }: { dish: Dish; eager?: boolean }) {
  const pantry = useAppStore((s) => s.pantry);
  // Блюдо целиком готовится из текущих запасов — тихий маркер в строке метаданных
  const cookable = useMemo(() => canCookFrom(dish, pantry), [dish, pantry]);

  return (
    <Link
      to={`/dish/${dish.id}`}
      className="group flex flex-col rounded-2xl border border-line bg-card p-2 transition-colors hover:border-ink-3/60"
    >
      <div className="relative">
        <DishImage dish={dish} className="aspect-[16/10] w-full rounded-xl" eager={eager} />
        {/* PRO-бейдж ровно один, тёплый янтарный */}
        {dish.tier === 'pro' && (
          <span className="absolute top-2 right-2 flex items-center gap-1 rounded-full bg-pro px-2 py-0.5 text-[10px] font-bold text-white">
            <Crown size={10} className="fill-current" />
            PRO
          </span>
        )}
      </div>
      <div className="flex min-h-[44px] flex-1 flex-col px-1 pt-2">
        <p className="line-clamp-2 text-sm leading-snug font-semibold text-ink">{dish.nameRu}</p>
        <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-2 tabular-nums">
          <Clock size={11} aria-hidden className="shrink-0" />
          <span className="truncate">{dishMetaLine(dish)}</span>
          {cookable && (
            <span
              title="Можно приготовить из запасов"
              aria-label="Можно приготовить из запасов"
              className="flex shrink-0 items-center"
            >
              <Check size={12} strokeWidth={3} className="text-good" />
            </span>
          )}
        </p>
      </div>
      <div className="mt-2 flex items-center gap-1.5 px-1 pb-1">
        <PlanButton dish={dish} />
        <FavButton dish={dish} />
      </div>
    </Link>
  );
}

/** Строка в режиме «Список»: миниатюра слева, метаданные и кнопки справа */
export function DishRow({ dish, eager }: { dish: Dish; eager?: boolean }) {
  const pantry = useAppStore((s) => s.pantry);
  const cookable = useMemo(() => canCookFrom(dish, pantry), [dish, pantry]);

  return (
    <Link
      to={`/dish/${dish.id}`}
      className="group flex items-center gap-3 rounded-2xl border border-line bg-card p-2 pr-2.5 transition-colors hover:border-ink-3/60"
    >
      <DishImage dish={dish} className="aspect-[16/10] w-24 shrink-0 rounded-xl sm:w-28" eager={eager} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-ink">{dish.nameRu}</p>
        <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-2 tabular-nums">
          <span className="truncate">{dishMetaLine(dish)}</span>
          {cookable && (
            <span title="Можно приготовить из запасов" className="flex shrink-0 items-center">
              <Check size={12} strokeWidth={3} className="text-good" />
            </span>
          )}
          {dish.tier === 'pro' && (
            <span className="flex shrink-0 items-center gap-0.5 rounded-full bg-pro/10 px-1.5 py-0.5 text-[10px] font-bold text-pro-ink">
              <Crown size={9} className="fill-current" />
              PRO
            </span>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <PlanButton dish={dish} compact />
        <FavButton dish={dish} />
      </div>
    </Link>
  );
}
