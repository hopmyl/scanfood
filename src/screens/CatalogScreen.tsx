import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChefHat, ChevronDown, LayoutGrid, List, RotateCcw, SlidersHorizontal, Search } from 'lucide-react';
import {
  CATEGORY_FILTERS,
  CUISINE_META,
  DIFFICULTY_META,
  DISHES,
  KCAL_RANGES,
  MEAT_META,
  TIME_RANGES,
  dishProteins,
  type CuisineId,
  type DishCategory,
  type ProteinId,
} from '../data/dishes';
import type { Difficulty } from '../data/dish-meta';
import { COLLECTIONS, COLLECTION_BY_ID } from '../data/collections';
import DishCard, { DishRow } from '../components/DishCard';
import SiteHeader from '../components/SiteHeader';
import { canCookFrom } from '../lib/match';
import { useAppStore } from '../store/useAppStore';
import { cn, pluralRu } from '../lib/utils';

/** Сколько карточек показываем сразу (остальные — кнопкой «Показать ещё») */
const PAGE_SIZE = 24;

/** Компактный выпадающий фильтр (одиночный выбор) — без чипсов и эмодзи */
function SelectMenu({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ id: string; label: string }>;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Закрытие по клику мимо и по Escape
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = options.find((o) => o.id === value);
  // Первый вариант всегда «все/любое» — если выбран он, кнопка нейтральная
  const active = value !== options[0]?.id;

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Фильтр: ${label}`}
        className={cn(
          'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
          active
            ? 'border-accent bg-accent-soft text-accent-ink'
            : 'border-line bg-card text-ink-2 hover:text-ink',
        )}
      >
        {active ? current?.label : label}
        <ChevronDown size={14} className={cn('shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-20 mt-1.5 max-h-[60vh] w-52 max-w-[calc(100vw-2.5rem)] overflow-y-auto rounded-2xl border border-line bg-card p-1.5 shadow-lg">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm transition-colors',
                o.id === value ? 'bg-accent-soft font-semibold text-accent-ink' : 'text-ink hover:bg-soft',
              )}
            >
              {o.label}
              {o.id === value && <Check size={14} strokeWidth={3} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Выпадающий мультивыбор «Мясо» (запрос владельца 2026-12-06: вместо одной
 * категории «Мясо» — говядина/свинина/баранина/фарш, как в выборе кухонь).
 * Клик по чипсу не закрывает панель — можно собрать сочетание; закрывается
 * кликом мимо и по Escape.
 */
function MultiSelectMenu({
  label,
  selected,
  options,
  onToggle,
  onClear,
}: {
  label: string;
  selected: Set<string>;
  options: Array<{ id: string; label: string }>;
  onToggle: (id: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const active = selected.size > 0;
  const title =
    active
      ? selected.size === 1
        ? options.find((o) => o.id === [...selected][0])?.label
        : `${label}: ${selected.size}`
      : label;

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Фильтр: ${label}`}
        className={cn(
          'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
          active
            ? 'border-accent bg-accent-soft text-accent-ink'
            : 'border-line bg-card text-ink-2 hover:text-ink',
        )}
      >
        {title}
        {active && (
          <span className="rounded-full bg-accent px-1.5 text-[10px] font-bold text-on-accent tabular-nums">
            {selected.size}
          </span>
        )}
        <ChevronDown size={14} className={cn('shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-20 mt-1.5 w-52 max-w-[calc(100vw-2.5rem)] rounded-2xl border border-line bg-card p-3 shadow-lg">
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={onClear} aria-pressed={!active} className={panelChip(!active)}>
              Любое
            </button>
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => onToggle(o.id)}
                aria-pressed={selected.has(o.id)}
                className={panelChip(selected.has(o.id))}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Сегментированный переключатель «Сетка / Список» */
function ViewSwitch({ view, onChange }: { view: 'grid' | 'list'; onChange: (v: 'grid' | 'list') => void }) {
  const opts = [
    { id: 'grid' as const, label: 'Сетка', icon: LayoutGrid },
    { id: 'list' as const, label: 'Список', icon: List },
  ];
  return (
    <div
      role="tablist"
      aria-label="Вид каталога"
      className="flex shrink-0 items-center rounded-full border border-line bg-card p-0.5"
    >
      {opts.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={view === id}
          onClick={() => onChange(id)}
          className={cn(
            'flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold transition-colors',
            view === id ? 'bg-ink text-app' : 'text-ink-2 hover:text-ink',
          )}
        >
          <Icon size={13} />
          <span className="hidden min-[420px]:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

const panelChip = (active: boolean) =>
  cn(
    'rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
    active ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line bg-card text-ink-2 hover:text-ink',
  );

export default function CatalogScreen() {
  const pantry = useAppStore((s) => s.pantry);

  const [category, setCategory] = useState<DishCategory | 'all'>('all');
  /** Калорийность: пустой набор = любая; несколько диапазонов = объединение */
  const [kcalIds, setKcalIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  /** Сложность: пустой набор = любая; несколько = объединение */
  const [difficulties, setDifficulties] = useState<Set<Difficulty>>(new Set());
  /** Время: 'any' | 'le15' | 'le30' | 'le60' */
  const [timeId, setTimeId] = useState('any');
  /** Выбранные кухни: пустой набор = все кухни; несколько = объединение */
  const [cuisines, setCuisines] = useState<Set<CuisineId>>(new Set());
  /** Виды мяса (запрос владельца 2026-12-06): пустой набор = любое; несколько = объединение */
  const [meats, setMeats] = useState<Set<ProteinId>>(new Set());
  /** Быстрые фильтры: можно приготовить из кладовой / без PRO */
  const [onlyStock, setOnlyStock] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  /** PRO-подборка (высокобелковое, без глютена, до 300 ₽…) — null = все блюда */
  const [collectionId, setCollectionId] = useState<string | null>(null);
  /** Пагинация: сколько карточек показано */
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  /** Вид каталога: сетка (3 колонки) или список (строки для планирования) */
  const [view, setView] = useState<'grid' | 'list'>(() =>
    typeof localStorage !== 'undefined' && localStorage.getItem('sr-catalog-view') === 'list' ? 'list' : 'grid',
  );
  /** Панель «Все фильтры» */
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    localStorage.setItem('sr-catalog-view', view);
  }, [view]);

  // Закрытие панели «Все фильтры» по клику мимо и по Escape
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  const toggleCuisine = (c: CuisineId) => {
    setCuisines((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  };

  const toggleMeat = (m: ProteinId) => {
    setMeats((prev) => {
      const next = new Set(prev);
      if (next.has(m)) next.delete(m);
      else next.add(m);
      return next;
    });
  };

  const toggleKcal = (id: string) => {
    setKcalIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleDifficulty = (d: Difficulty) => {
    setDifficulties((prev) => {
      const next = new Set(prev);
      if (next.has(d)) next.delete(d);
      else next.add(d);
      return next;
    });
  };

  const filtered = useMemo(() => {
    const kcalRanges = KCAL_RANGES.filter((r) => kcalIds.has(r.id));
    const timeRange = TIME_RANGES.find((r) => r.id === timeId);
    const q = query.trim().toLowerCase();

    return DISHES.filter((d) => {
      if (collectionId && !COLLECTION_BY_ID.get(collectionId)?.ids.has(d.id)) return false;
      if (category !== 'all' && d.category !== category) return false;
      if (cuisines.size > 0 && !cuisines.has(d.cuisine ?? 'russian')) return false;
      // Вид мяса: блюдо проходит, если у него есть хотя бы один из выбранных тегов
      if (meats.size > 0 && !dishProteins(d).some((t) => meats.has(t))) return false;
      // Калории: блюдо проходит, если попадает хотя бы в один выбранный диапазон
      if (kcalRanges.length > 0) {
        const inAny = kcalRanges.some(
          (r) =>
            (r.min === undefined || d.kcal >= r.min) &&
            (r.max === undefined || d.kcal <= r.max),
        );
        if (!inAny) return false;
      }
      if (difficulties.size > 0 && (!d.difficulty || !difficulties.has(d.difficulty))) return false;
      if (timeRange?.max !== undefined && (d.timeMin ?? Infinity) > timeRange.max) return false;
      if (onlyStock && !canCookFrom(d, pantry)) return false;
      if (onlyFree && d.tier === 'pro') return false;
      if (q && !d.nameEn.toLowerCase().includes(q) && !d.nameRu.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [category, kcalIds, query, cuisines, meats, difficulties, timeId, onlyStock, onlyFree, collectionId, pantry]);

  // Любое изменение фильтров — показываем снова первую страницу
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [category, kcalIds, query, cuisines, meats, difficulties, timeId, onlyStock, onlyFree, collectionId]);

  const hasActiveFilters =
    category !== 'all' ||
    kcalIds.size > 0 ||
    query.trim() !== '' ||
    cuisines.size > 0 ||
    meats.size > 0 ||
    difficulties.size > 0 ||
    timeId !== 'any' ||
    onlyStock ||
    onlyFree ||
    collectionId !== null;

  /** Активны скрытые фильтры (панель «Все фильтры») — индикатор-точка на кнопке */
  const hiddenFiltersActive =
    cuisines.size > 0 || kcalIds.size > 0 || difficulties.size > 0 || onlyStock;

  const reset = () => {
    setCategory('all');
    setKcalIds(new Set());
    setQuery('');
    setCuisines(new Set());
    setMeats(new Set());
    setDifficulties(new Set());
    setTimeId('any');
    setOnlyStock(false);
    setOnlyFree(false);
    setCollectionId(null);
  };

  const visible = filtered.slice(0, visibleCount);
  const restCount = filtered.length - visibleCount;

  return (
    <div>
      {/* Компактная шапка: логотип + бейдж тарифа */}
      <SiteHeader tagline="Из того, что есть — в то, что вкусно" />

      {/* Строка 1: поиск + переключатель вида */}
      <div className="mb-2.5 flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={17} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Найти блюдо: борщ, сырники…"
            className="w-full rounded-full border border-line bg-card py-2.5 pr-4 pl-10 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
          />
        </div>
        <ViewSwitch view={view} onChange={setView} />
      </div>

      {/* Строка 2: 3 выпадающих фильтра + «Без PRO» + «Все фильтры».
          Переносятся на новую строку: overflow у ленты клипал бы выпадающие панели. */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SelectMenu
          label="Категория"
          value={category}
          onChange={(id) => setCategory(id as DishCategory | 'all')}
          options={CATEGORY_FILTERS.map((c) => ({
            id: c.id,
            label: c.id === 'all' ? 'Все категории' : c.labelRu,
          }))}
        />
        {/* «Мясо» вместо прежней категории «Мясо»: говядина/свинина/баранина/фарш */}
        <MultiSelectMenu
          label="Мясо"
          selected={meats}
          options={(Object.entries(MEAT_META) as Array<[ProteinId, { labelRu: string }]>).map(
            ([id, m]) => ({ id, label: m.labelRu }),
          )}
          onToggle={(id) => toggleMeat(id as ProteinId)}
          onClear={() => setMeats(new Set())}
        />
        <SelectMenu
          label="Время"
          value={timeId}
          onChange={setTimeId}
          options={TIME_RANGES.map((r) => ({
            id: r.id,
            label: r.id === 'any' ? 'Любое время' : r.labelRu,
          }))}
        />
        <SelectMenu
          label="Подборка"
          value={collectionId ?? 'any'}
          onChange={(id) => setCollectionId(id === 'any' ? null : id)}
          options={[
            { id: 'any', label: 'Все подборки' },
            ...COLLECTIONS.map((c) => ({ id: c.id, label: c.titleRu })),
          ]}
        />
        <button
          type="button"
          onClick={() => setOnlyFree((v) => !v)}
          aria-pressed={onlyFree}
          className={cn(
            'shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
            onlyFree
              ? 'border-accent bg-accent-soft text-accent-ink'
              : 'border-line bg-card text-ink-2 hover:text-ink',
          )}
        >
          Без PRO
        </button>
        <div ref={moreRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-expanded={moreOpen}
            className={cn(
              'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
              hiddenFiltersActive
                ? 'border-accent bg-accent-soft text-accent-ink'
                : 'border-line bg-card text-ink-2 hover:text-ink',
            )}
          >
            <SlidersHorizontal size={14} />
            Все фильтры
            {hiddenFiltersActive && <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />}
          </button>
          {moreOpen && (
            <div className="absolute right-0 top-full z-20 mt-1.5 w-[min(340px,calc(100vw-2.5rem))] rounded-2xl border border-line bg-card p-3.5 shadow-lg">
              <p className="mb-1.5 text-[11px] font-bold tracking-wide text-ink-3 uppercase">Кухня</p>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(CUISINE_META) as CuisineId[]).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => toggleCuisine(c)}
                    aria-pressed={cuisines.has(c)}
                    className={panelChip(cuisines.has(c))}
                  >
                    {CUISINE_META[c].labelRu}
                  </button>
                ))}
              </div>
              <p className="mt-3 mb-1.5 text-[11px] font-bold tracking-wide text-ink-3 uppercase">Калории</p>
              <div className="flex flex-wrap gap-1.5">
                {KCAL_RANGES.map((r) => {
                  const isAny = r.id === 'any';
                  const active = isAny ? kcalIds.size === 0 : kcalIds.has(r.id);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => (isAny ? setKcalIds(new Set()) : toggleKcal(r.id))}
                      aria-pressed={active}
                      className={panelChip(active)}
                    >
                      {isAny ? 'Любая' : `${r.labelRu} ккал`}
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 mb-1.5 text-[11px] font-bold tracking-wide text-ink-3 uppercase">Сложность</p>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'any' as const, labelRu: 'Любая' },
                    ...(Object.entries(DIFFICULTY_META).map(([id, m]) => ({ id, labelRu: m.labelRu })) as Array<{
                      id: Difficulty;
                      labelRu: string;
                    }>),
                  ]
                ).map((r) => {
                  const isAny = r.id === 'any';
                  const active = isAny ? difficulties.size === 0 : difficulties.has(r.id);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => (isAny ? setDifficulties(new Set()) : toggleDifficulty(r.id))}
                      aria-pressed={active}
                      className={panelChip(active)}
                    >
                      {r.labelRu}
                    </button>
                  );
                })}
              </div>
              <label className="mt-3.5 flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-line bg-soft/60 px-3 py-2.5">
                <span className="text-sm font-medium text-ink">Только из запасов</span>
                <span className="relative inline-flex">
                  <input
                    type="checkbox"
                    checked={onlyStock}
                    onChange={(e) => setOnlyStock(e.target.checked)}
                    className="peer sr-only"
                  />
                  <span
                    className={cn(
                      'flex h-6 w-10 items-center rounded-full px-0.5 transition-colors peer-checked:bg-accent',
                      onlyStock ? 'bg-accent' : 'bg-line',
                    )}
                  >
                    <span
                      className={cn(
                        'h-5 w-5 rounded-full bg-white shadow transition-transform',
                        onlyStock && 'translate-x-4',
                      )}
                    />
                  </span>
                </span>
              </label>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={reset}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-line py-2 text-xs font-semibold text-ink-2 transition-colors hover:text-ink"
                >
                  <RotateCcw size={12} />
                  Сбросить все фильтры
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Счётчик результатов */}
      <p className="mb-3 text-xs text-ink-2 tabular-nums">
        Найдено: {filtered.length} {pluralRu(filtered.length, 'блюдо', 'блюда', 'блюд')}
        {hasActiveFilters && (
          <button
            type="button"
            onClick={reset}
            className="ml-2 font-medium text-accent hover:underline"
          >
            сбросить
          </button>
        )}
      </p>

      {/* Сетка (3 в ряд на десктопе, контейнер 1160px) / Список (компактные строки) */}
      {filtered.length > 0 ? (
        <>
          {view === 'grid' ? (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {visible.map((dish, i) => (
                // Первые 6 карточек — выше первого экрана: грузим без lazy (баг-репорт 2026-12-05 №1)
                <DishCard key={dish.id} dish={dish} eager={i < 6} />
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {visible.map((dish, i) => (
                <DishRow key={dish.id} dish={dish} eager={i < 4} />
              ))}
            </div>
          )}
          {restCount > 0 && (
            <button
              type="button"
              onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl border border-line bg-card py-3 text-sm font-semibold text-ink transition-colors hover:border-ink-3/60"
            >
              Показать ещё {Math.min(PAGE_SIZE, restCount)} из {restCount}{' '}
              {pluralRu(restCount, 'блюдо', 'блюда', 'блюд')}
            </button>
          )}
        </>
      ) : (
        <div className="flex flex-col items-center rounded-2xl border border-dashed border-line bg-soft/50 py-12 text-center">
          <ChefHat size={36} className="mb-2 text-ink-3" aria-hidden />
          <p className="text-sm font-medium text-ink">Ничего не нашлось</p>
          <p className="mt-1 mb-4 text-xs text-ink-2">Попробуйте изменить фильтры или запрос</p>
          <button
            type="button"
            onClick={reset}
            className="flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-strong"
          >
            <RotateCcw size={13} />
            Сбросить фильтры
          </button>
        </div>
      )}
    </div>
  );
}
