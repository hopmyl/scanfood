import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarPlus,
  Check,
  ChefHat,
  Clock,
  CookingPot,
  Crown,
  Globe,
  Heart,
  Lock,
  Minus,
  NotebookPen,
  Plus,
  RotateCcw,
  Share2,
  ShoppingBasket,
  Sparkles,
} from 'lucide-react';
import {
  CATEGORY_META,
  CUISINE_META,
  DIFFICULTY_META,
  DISHES,
  FREE_DISHES_COUNT,
  PRO_DISHES_COUNT,
  type Dish,
} from '../data/dishes';
import { coveredBy, pantryProductsUsed } from '../lib/match';
import { DishImage } from '../components/DishCard';
import CookMode from '../components/CookMode';
import PlanPicker from '../components/PlanPicker';
import { fetchProRecipe } from '../lib/pro-client';
import { useAppStore } from '../store/useAppStore';
import { cn, formatAmount, formatKcal, pluralRu } from '../lib/utils';
import { ymGoal } from '../lib/analytics';
import { setPageMeta } from '../lib/page-meta';

const MAX_PORTIONS_LITE = 2;
const MAX_PORTIONS_PRO = 12;

export default function DishScreen() {
  const { id } = useParams<{ id: string }>();
  const dish = DISHES.find((d) => d.id === id);

  useEffect(() => {
    if (!dish) {
      return setPageMeta({
        title: 'Рецепт не найден — СканРецепт',
        path: id ? `/dish/${id}` : '/',
      });
    }
    return setPageMeta({
      title: `${dish.nameRu} — рецепт | СканРецепт`,
      description: `${dish.nameRu}: ~${dish.timeMin ?? '?'} мин, ${dish.kcal} ккал на порцию. Шаги и ингредиенты в СканРецепт.`,
      path: `/dish/${dish.id}`,
    });
  }, [dish, id]);

  const isPro = useAppStore((s) => s.userProfile.isPro);
  const isFav = useAppStore((s) => (dish ? s.favorites.includes(dish.id) : false));
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const addToShoppingList = useAppStore((s) => s.addToShoppingList);
  const addDiaryEntry = useAppStore((s) => s.addDiaryEntry);
  const markCooked = useAppStore((s) => s.markCooked);
  const pantry = useAppStore((s) => s.pantry);
  // ⚠️ селектор возвращает стабильную ссылку (массив из стора),
  // производную считаем через useMemo — иначе getSnapshot не кэшируется (Zustand 5)
  const shoppingList = useAppStore((s) => s.shoppingList);
  const shoppingNames = useMemo(
    () => shoppingList.map((i) => i.name.toLowerCase()),
    [shoppingList],
  );

  const [portions, setPortions] = useState(dish?.servings ?? 1);
  const [justAdded, setJustAdded] = useState(false);
  const [portionHint, setPortionHint] = useState(false);
  /** «Ссылка скопирована» — подтверждение после фолбэка копирования (без navigator.share) */
  const [linkCopied, setLinkCopied] = useState(false);
  /** Режим готовки на кухне (крупный шрифт + таймеры) */
  const [cookOpen, setCookOpen] = useState(false);
  /** Сколько продуктов вычтено «Приготовлено» — для короткого подтверждения */
  const [cookedInfo, setCookedInfo] = useState<number | null>(null);
  /** Пикер «В план»: день + приём пищи + Покупки (запрос владельца 2026-12-06) */
  const [planOpen, setPlanOpen] = useState(false);
  /** Статус «В плане» из стора — живёт при переходах между страницами и возврате.
   *  Строка-примитив (а не объект) — селектор Zustand 5 обязан быть стабильным. */
  const plannedInfo = useAppStore((s) => {
    const e = s.diary.find((x) => x.kind === 'planned' && x.dishId === dish?.id);
    return e ? `${e.date}·${e.meal}` : null;
  });

  /** Записано ли блюдо в дневник СЕГОДНЯ — из стора, а не из таймера.
   *  Баг-репорт 2026-12-06 №3: статус «Записано в дневник»/«Приготовлено»
   *  сбрасывался через 2 секунды и после закрытия «Готовить на кухне».
   *  Теперь кнопки остаются активными, пока запись сегодняшнего дня есть в дневнике. */
  const eatenToday = useAppStore((s) => {
    if (!dish) return false;
    const t = new Date();
    const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    return s.diary.some((x) => x.kind === 'eaten' && x.dishId === dish.id && x.date === today);
  });

  /** Смена блюда: возвращаем порции к базовым и чистим транзиентные подтверждения */
  useEffect(() => {
    setPortions(dish?.servings ?? 1);
    setJustAdded(false);
    setCookedInfo(null);
  }, [dish?.id]);

  /* Безопасность пайволла (2026-12-06): тексты PRO-блюд приходят с
   * api/pro-recipe только при активной подписке/триале — на клиенте у них
   * пустые ingredients. Пока не загрузилось — скелетон, при сбое — ретрай. */
  const [proRecipe, setProRecipe] = useState<Dish['ingredients'] | null>(null);
  const [proSteps, setProSteps] = useState<string[] | null>(null);
  const [proState, setProState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [proRetry, setProRetry] = useState(0);

  useEffect(() => {
    if (!dish || dish.tier !== 'pro' || !isPro || dish.ingredients.length > 0) return;
    let alive = true;
    setProState('loading');
    fetchProRecipe(dish.id)
      .then((r) => {
        if (!alive) return;
        setProRecipe(r.ingredients);
        setProSteps(r.steps);
        setProState('ready');
      })
      .catch(() => {
        if (!alive) return;
        setProState('error');
      });
    return () => {
      alive = false;
    };
  }, [dish?.id, dish?.tier, dish?.ingredients.length, isPro, proRetry]);

  if (!dish) {
    return (
      <div className="flex flex-col items-center py-20 text-center">
        <ChefHat size={40} className="mb-3 text-ink-3" aria-hidden />
        <h1 className="mb-1 font-sans text-lg font-bold text-ink">Рецепт не найден</h1>
        <p className="mb-5 text-sm text-ink-2">Возможно, ссылка устарела</p>
        <Link
          to="/"
          className="rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent hover:bg-accent-strong"
        >
          В каталог
        </Link>
      </div>
    );
  }

  const meta = CATEGORY_META[dish.category];
  const maxPortions = isPro ? MAX_PORTIONS_PRO : MAX_PORTIONS_LITE;
  const atCap = !isPro && portions >= MAX_PORTIONS_LITE;
  /** Авторское блюдо без подписки: показываем витрину вместо рецепта */
  const locked = dish.tier === 'pro' && !isPro;
  /** Полный рецепт: у PRO-блюд тексты подгружаются с сервера по подписке */
  const full: Dish =
    proRecipe && proSteps ? { ...dish, ingredients: proRecipe, steps: proSteps } : dish;
  /** Счётчики для витрины пайволла: текстов в бандле нет, но числа честные */
  const ingCount = dish.ingCount ?? dish.ingredients.length;
  const stepCount = dish.stepCount ?? dish.steps.length;

  /** Слот приёма пищи по текущему часу — для быстрой записи в дневник */
  const currentMeal = (): 'breakfast' | 'lunch' | 'dinner' | 'snack' => {
    const h = new Date().getHours();
    if (h < 11) return 'breakfast';
    if (h < 16) return 'lunch';
    if (h < 22) return 'dinner';
    return 'snack';
  };

  /** Поделиться рецептом: системный шеринг на телефоне (iOS/Android),
   *  на десктопе без navigator.share — копирование ссылки в буфер */
  const shareDish = async () => {
    if (!dish) return;
    const url = window.location.href;
    const payload = { title: dish.nameRu, text: `${dish.nameRu} — рецепт на СканРецепт`, url };
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share(payload);
      } else {
        await navigator.clipboard.writeText(url);
        setLinkCopied(true);
        window.setTimeout(() => setLinkCopied(false), 2200);
      }
    } catch {
      /* пользователь закрыл шэр-лист — ничего не делаем */
    }
  };

  const logToDiary = () => {
    if (!dish) return;
    if (eatenToday) return; // уже в дневнике сегодня — не дублируем запись
    const p = new Date();
    const iso = `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}-${String(p.getDate()).padStart(2, '0')}`;
    addDiaryEntry({
      date: iso,
      meal: currentMeal(),
      kind: 'eaten',
      dishId: dish.id,
      name: dish.nameRu,
      kcal: dish.kcal,
      p: dish.bju.p,
      f: dish.bju.f,
      c: dish.bju.c,
    });
    ymGoal('diary_add'); // цель: блюдо записано в дневник
  };

  /** «Приготовлено» (анти-отходы): ужин в дневник + авто-вычитание продуктов из Кладовой */
  const markCookedNow = () => {
    if (!dish) return;
    const used = pantryProductsUsed(full, pantry);
    markCooked(used);
    logToDiary();
    setCookedInfo(used.length);
    window.setTimeout(() => setCookedInfo(null), 3600);
  };

  /** Финал режима готовки — то же «Приготовлено» */
  const handleCookedFromKitchen = () => {
    markCookedNow();
  };

  const changePortions = (delta: number) => {
    const next = portions + delta;
    if (next < 1) return;
    if (next > maxPortions) {
      setPortionHint(true);
      window.setTimeout(() => setPortionHint(false), 2600);
      return;
    }
    setPortions(next);
  };

  /** Количество с учётом порций: «400 г», «1,5 шт», «горсть».
   *  У блюд с базой на несколько порций (Борщ: 6) множитель относительный —
   *  при базовых порциях показываем граммовку рецепта как есть (баг-репорт 2026-12-06). */
  const scale = portions / (dish.servings ?? 1);
  const qtyLine = (ing: { qty?: number; unit?: string; note?: string }): string => {
    if (ing.qty !== undefined) {
      return [formatAmount(ing.qty * scale), ing.unit].filter(Boolean).join(' ');
    }
    return ing.note ?? '';
  };

  const addOne = (ing: { name: string; qty?: number; unit?: string; note?: string }) => {
    addToShoppingList([
      { name: ing.name, qty: qtyLine(ing) || undefined, dishId: dish.id },
    ]);
  };

  const addAll = () => {
    const items = full.ingredients
      .filter((ing) => !coveredBy(ing.name, pantry)) // то, чего нет в запасах
      .map((ing) => ({ name: ing.name, qty: qtyLine(ing) || undefined, dishId: dish.id }));
    addToShoppingList(items);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 2000);
  };

  const bjuCells = [
    { label: 'Ккал', value: dish.kcal },
    { label: 'Белки', value: `${dish.bju.p} г` },
    { label: 'Жиры', value: `${dish.bju.f} г` },
    { label: 'Углев.', value: `${dish.bju.c} г` },
  ];

  return (
    <div>
      {/* Верхняя панель */}
      <div className="mb-3 flex items-center justify-between">
        <Link
          to="/"
          aria-label="Назад в каталог"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-card text-ink shadow-sm transition-colors hover:bg-soft"
        >
          <ArrowLeft size={20} />
        </Link>
        <div className="flex items-center gap-2">
          {/* «В план» — рядом с «В избранное»; статус ✓ из стора живёт при возврате на рецепт */}
          <button
            type="button"
            onClick={() => setPlanOpen(true)}
            aria-label={plannedInfo ? 'Уже в плане — открыть выбор дня' : 'Добавить в план'}
            title={plannedInfo ? 'Уже в плане' : undefined}
            className={cn(
              'flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold shadow-sm transition-colors',
              plannedInfo
                ? 'border border-good/40 bg-good/10 text-good'
                : 'bg-card text-ink hover:bg-soft',
            )}
          >
            {plannedInfo ? <Check size={16} strokeWidth={3} /> : <CalendarPlus size={16} className="text-accent" />}
            {plannedInfo ? 'В плане' : 'В план'}
          </button>
          <button
            type="button"
            onClick={() => toggleFavorite(dish.id)}
            aria-pressed={isFav}
            aria-label={isFav ? 'Убрать из избранного' : 'Добавить в избранное'}
            className={cn(
              'flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold shadow-sm transition-colors',
              isFav ? 'bg-accent text-on-accent' : 'bg-card text-ink hover:bg-soft',
            )}
          >
            <Heart size={16} className={cn(isFav && 'fill-current')} />
            {isFav ? 'В избранном' : 'В избранное'}
          </button>
          {/* Поделиться: иконка-пилл рядом с «В избранное»; системный шэринг/копирование ссылки */}
          <button
            type="button"
            onClick={shareDish}
            aria-label="Поделиться рецептом"
            title="Поделиться рецептом"
            className={cn(
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-full shadow-sm transition-colors',
              linkCopied ? 'bg-good/10 text-good' : 'bg-card text-ink hover:bg-soft',
            )}
          >
            {linkCopied ? <Check size={16} strokeWidth={3} /> : <Share2 size={16} />}
          </button>
        </div>
      </div>

      {/* Десктоп: две колонки — слева фото/название/кнопки, справа рецепт.
          На мобильном гриды выключены (lg:) — линейный стек как раньше. */}
      <div className="lg:grid lg:grid-cols-[minmax(0,46%)_minmax(0,1fr)] lg:items-start lg:gap-10">
      <div className="lg:sticky lg:top-4">
      {/* Фото */}
      <div className="relative overflow-hidden rounded-3xl shadow-sm">
        <DishImage dish={dish} className="aspect-[4/3] w-full" eager />
        <span className="absolute top-3 left-3 rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-sm">
          {formatKcal(dish.kcal)}
        </span>
      </div>

      {/* Заголовок: только русское название — английские дубли убраны (аудит 2026-12-04) */}
      <div className="mt-4 mb-1">
        <h1 className="font-sans text-xl leading-tight font-bold text-ink">{dish.nameRu}</h1>
      </div>
      {/* Теги: категория, время, сложность и кухня — раньше были только фильтрами каталога.
          Без эмодзи (баг-репорт 2026-12-05 №2): текстовые чипы + монохромные SVG-иконки */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-xs font-medium text-accent-ink">
          {meta.labelRu}
        </span>
        {dish.timeMin !== undefined && (
          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-card px-3 py-1 text-xs font-medium text-ink-2">
            <Clock size={12} aria-hidden />
            {dish.timeMin} мин
          </span>
        )}
        {dish.difficulty && (
          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-card px-3 py-1 text-xs font-medium text-ink-2">
            <Sparkles size={12} aria-hidden />
            Сложность: {DIFFICULTY_META[dish.difficulty].labelRu.toLowerCase()}
          </span>
        )}
        {dish.cuisine && (
          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-card px-3 py-1 text-xs font-medium text-ink-2">
            <Globe size={12} aria-hidden />
            {CUISINE_META[dish.cuisine].labelRu} кухня
          </span>
        )}
      </div>

      {/* Быстрая запись в дневник — только для открытых рецептов:
          на пайволле кнопки дневника и готовки неактивны (аудит 2026-12-04) */}
      {!locked && (
        <button
          type="button"
          onClick={logToDiary}
          aria-live="polite"
          className={cn(
            'mt-3 flex w-full items-center justify-center gap-2 rounded-2xl border py-2.5 text-sm font-semibold transition-colors',
            eatenToday
              ? 'border-good/40 bg-good/10 text-good'
              : 'border-line bg-card text-ink hover:bg-soft',
          )}
        >
          {eatenToday ? <Check size={16} strokeWidth={3} /> : <NotebookPen size={16} className="text-accent" />}
          {eatenToday ? 'Записано в дневник' : `Записать в дневник · ~${dish.kcal} ккал`}
        </button>
      )}

      {/* Кухня: режим готовки — только для открытых рецептов (пайволл: у PRO-блюд шаги закрыты,
          кнопка ведёт на тарифы, а CookMode не рендерится вовсе — двойная защита) */}
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        {locked ? (
          <Link
            to="/pro"
            aria-label="Режим готовки откроется с PRO"
            className="col-span-2 flex items-center justify-center gap-2 rounded-2xl bg-accent py-3 text-sm font-semibold text-on-accent shadow-[0_10px_24px_rgba(101,163,13,0.22)] transition-[transform,background-color] hover:bg-accent-strong active:scale-[0.99]"
          >
            <Crown size={16} className="fill-current" />
            Готовить на кухне · PRO
          </Link>
        ) : dish.tier === 'pro' && !proRecipe ? (
          <Link
            to="/pro"
            aria-label="Режим готовки откроется, когда рецепт загрузится"
            className="col-span-2 flex items-center justify-center gap-2 rounded-2xl bg-ink/55 py-3 text-sm font-semibold text-app/85"
          >
            <Crown size={16} className="fill-current" />
            Рецепт загружается…
          </Link>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setCookOpen(true)}
              className="flex items-center justify-center gap-2 rounded-2xl bg-accent py-3 text-sm font-semibold text-on-accent shadow-[0_10px_24px_rgba(101,163,13,0.22)] transition-[transform,background-color] hover:bg-accent-strong active:scale-[0.99]"
            >
              <CookingPot size={16} />
              Готовить на кухне
            </button>
            <button
              type="button"
              onClick={markCookedNow}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-2xl py-3 text-sm font-semibold transition-colors',
                eatenToday
                  ? 'bg-good/10 text-good'
                  : 'border border-line bg-card/90 text-ink-2 hover:text-ink',
              )}
            >
              <Check size={15} strokeWidth={3} />
              {eatenToday ? 'Приготовлено · в дневнике' : 'Приготовлено'}
            </button>
          </>
        )}
      </div>
      {cookedInfo !== null && (
        <p className="mt-1.5 text-center text-[11px] font-medium text-good" role="status">
          Блюдо в дневнике · из Кладовой вычтено {cookedInfo}{' '}
          {pluralRu(cookedInfo, 'продукт', 'продукта', 'продуктов')}
        </p>
      )}

      </div>
      <div className="min-w-0">
      {/* ===== КБЖУ, порции, ингредиенты и шаги — только вне замка ===== */}
      {locked ? (
        /* ---------- Витрина авторского блюда: рецепт — с PRO ---------- */
        <section className="mt-5 rounded-3xl border border-pro/30 bg-card p-5 text-center shadow-sm">
          <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-pro/10 text-pro">
            <Crown size={26} className="fill-current" />
          </span>
          <h2 className="text-lg font-bold text-ink">Рецепт из PRO-коллекции</h2>
          <p className="mt-1 text-sm text-ink-2">
            {ingCount}{' '}
            {pluralRu(ingCount, 'ингредиент', 'ингредиента', 'ингредиентов')} и{' '}
            {stepCount} {pluralRu(stepCount, 'шаг', 'шага', 'шагов')} откроются с
            подпиской PRO
          </p>
          <ul className="mt-4 space-y-2 text-left">
            <li className="flex items-center gap-2.5 rounded-xl bg-soft px-3.5 py-2.5 text-sm text-ink">
              <Sparkles size={16} className="shrink-0 text-accent" />
              Каталог — {FREE_DISHES_COUNT + PRO_DISHES_COUNT}{' '}
              {pluralRu(FREE_DISHES_COUNT + PRO_DISHES_COUNT, 'блюдо', 'блюда', 'блюд')}:{' '}
              {FREE_DISHES_COUNT} бесплатно, {PRO_DISHES_COUNT}{' '}
              {pluralRu(PRO_DISHES_COUNT, 'авторское', 'авторских', 'авторских')} — с PRO
            </li>
            <li className="flex items-center gap-2.5 rounded-xl bg-soft px-3.5 py-2.5 text-sm text-ink">
              <Sparkles size={16} className="shrink-0 text-accent" />
              5 сканов в неделю и КБЖУ без размытия
            </li>
          </ul>
          <Link
            to="/pro"
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-pro py-3 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
          >
            <Crown size={16} className="fill-current" />
            Как получить PRO
          </Link>
          <Link
            to="/profile"
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-2xl border border-line bg-card py-2.5 text-xs font-semibold text-ink transition-colors hover:bg-soft"
          >
            Создать аккаунт — неделя PRO бесплатно
          </Link>
          <p className="mt-2 text-[11px] text-ink-3">
            7 дней PRO бесплатно сразу после регистрации, дальше — по подписке.
          </p>
        </section>
      ) : (
        <>
      {/* ===== КБЖУ: в Лайте размыто, в PRO открыто ===== */}
      <section className="mt-5" aria-label="КБЖУ на порцию">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-bold text-ink">КБЖУ на порцию</h2>
          {!isPro && (
            <span className="flex items-center gap-1 rounded-full bg-pro/10 px-2.5 py-0.5 text-[11px] font-semibold text-pro-ink">
              <Crown size={12} className="fill-current" />
              PRO
            </span>
          )}
        </div>
        <div className="relative overflow-hidden rounded-2xl border border-line bg-card p-4">
          <div
            className={cn(
              'grid grid-cols-4 gap-2',
              !isPro && 'pointer-events-none blur-[7px] select-none',
            )}
            aria-hidden={!isPro}
          >
            {bjuCells.map((c) => (
              <div key={c.label} className="text-center">
                <p className="text-lg leading-tight font-bold text-ink">{c.value}</p>
                <p className="mt-0.5 text-[10px] text-ink-2">{c.label}</p>
              </div>
            ))}
          </div>
          {!isPro && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-card/50">
              <Lock size={17} className="text-accent" />
              <p className="text-xs font-semibold text-ink">КБЖУ доступно в PRO</p>
              <Link
                to="/pro"
                className="mt-0.5 rounded-full bg-accent px-3.5 py-1.5 text-[11px] font-semibold text-on-accent transition-colors hover:bg-accent-strong"
              >
                Как получить PRO
              </Link>
            </div>
          )}
        </div>
        {isPro && portions > 1 && (
          <p className="mt-1.5 text-[11px] text-ink-2">
            Итого на {portions} {pluralRu(portions, 'порцию', 'порции', 'порций')}:{' '}
            {dish.kcal * portions} ккал · Б {dish.bju.p * portions} · Ж {dish.bju.f * portions} · У{' '}
            {dish.bju.c * portions} г
          </p>
        )}
      </section>

      {/* ===== Порции: Лайт 1–2, PRO до 12 ===== */}
      <section className="mt-4" aria-label="Количество порций">
        <div className="flex items-center justify-between rounded-2xl border border-line bg-card px-4 py-3">
          <div>
            <p className="text-sm font-semibold text-ink">Порции</p>
            <p className="mt-0.5 text-[11px] text-ink-2">
              {isPro ? 'Ингредиенты пересчитаются автоматически' : 'В Лайте — до 2 человек, в PRO — до 12 человек'}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => changePortions(-1)}
              disabled={portions <= 1}
              aria-label="Убрать порцию"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-soft text-ink transition-colors hover:bg-line disabled:opacity-40"
            >
              <Minus size={15} />
            </button>
            <span className="w-5 text-center text-base font-bold text-ink" aria-live="polite">
              {portions}
            </span>
            <button
              type="button"
              onClick={() => changePortions(1)}
              aria-label={atCap ? 'Больше порций — в PRO' : 'Добавить порцию'}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-on-accent transition-colors hover:bg-accent-strong"
            >
              {atCap ? <Lock size={13} /> : <Plus size={15} />}
            </button>
          </div>
        </div>
        {portionHint && (
          <p className="mt-1.5 flex items-center gap-1 text-[11px] font-medium text-accent-ink">
            <Crown size={12} className="fill-current" />
            Больше 2 порций — в PRO: пересчёт ингредиентов и КБЖУ без размытия
          </p>
        )}
      </section>

      {/* ===== Ингредиенты и шаги: у PRO-блюд тексты приходят с api/pro-recipe
           (сервер проверяет подписку/триал), пока грузятся — скелетон ===== */}
      {dish.tier === 'pro' && !proRecipe ? (
        proState === 'error' ? (
          <section className="mt-5 rounded-2xl border border-line bg-card p-6 text-center">
            <ChefHat size={28} className="mx-auto mb-2 text-ink-3" aria-hidden />
            <p className="text-sm font-semibold text-ink">Рецепт не загрузился</p>
            <p className="mt-1 text-xs text-ink-2">
              Проверьте интернет и подписку в профиле — тексты авторских блюд отдаёт сервер
            </p>
            <button
              type="button"
              onClick={() => setProRetry((n) => n + 1)}
              className="mx-auto mt-3 flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-strong"
            >
              <RotateCcw size={13} />
              Повторить
            </button>
          </section>
        ) : (
          <section className="mt-5" aria-label="Рецепт загружается">
            <div className="mb-2 h-5 w-36 animate-pulse rounded-full bg-soft" />
            <div className="space-y-2">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-2xl bg-soft" style={{ animationDelay: `${i * 120}ms` }} />
              ))}
            </div>
          </section>
        )
      ) : (
        <>
      {/* ===== Ингредиенты с учётом порций ===== */}
      <section className="mt-5">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="dish-prep__heading text-lg font-bold text-ink">Ингредиенты</h2>
          <span className="rounded-full bg-soft px-2.5 py-1 text-[11px] font-medium text-ink-2">
            на {portions} {pluralRu(portions, 'порцию', 'порции', 'порций')}
          </span>
        </div>
        <ul className="overflow-hidden rounded-2xl border border-line/90 bg-gradient-to-b from-card to-soft/35 shadow-[0_1px_0_rgba(41,37,36,0.04)]">
          {full.ingredients.map((ing, idx) => {
            const atHome = coveredBy(ing.name, pantry);
            const inList = shoppingNames.includes(ing.name.toLowerCase());
            return (
              <li
                key={ing.name}
                className={cn(
                  'flex items-center justify-between gap-3 px-4 py-3',
                  idx > 0 && 'border-t border-line/80',
                )}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{ing.name}</p>
                  {qtyLine(ing) && <p className="mt-0.5 text-xs text-ink-2">{qtyLine(ing)}</p>}
                </div>
                {atHome ? (
                  <span
                    className="flex shrink-0 items-center gap-1 rounded-full bg-good/10 px-2.5 py-1 text-[11px] font-medium text-good"
                    title="Есть в запасах"
                  >
                    <Check size={12} strokeWidth={3} />
                    дома
                  </span>
                ) : inList ? (
                  <span
                    className="flex shrink-0 items-center gap-1 rounded-full bg-soft px-2.5 py-1 text-[11px] text-ink-2"
                    title="Уже в списке покупок"
                  >
                    <ShoppingBasket size={12} />
                    в списке
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => addOne(ing)}
                    aria-label={`Добавить «${ing.name}» в список покупок`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent transition-colors hover:bg-accent hover:text-on-accent"
                  >
                    <Plus size={15} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          onClick={addAll}
          className={cn(
            'mt-3 flex w-full items-center justify-center gap-2 rounded-2xl py-3 text-sm font-semibold text-on-accent transition-colors',
            justAdded ? 'bg-pro' : 'bg-accent shadow-[0_8px_20px_rgba(101,163,13,0.18)] hover:bg-accent-strong',
          )}
        >
          {justAdded ? <Check size={17} /> : <ShoppingBasket size={17} />}
          {justAdded ? 'Добавлено в список покупок' : 'Всё в список покупок'}
        </button>
        <p className="mt-1.5 text-center text-[11px] text-ink-3">
          Количество в списке — на {portions}{' '}
          {pluralRu(portions, 'порцию', 'порции', 'порций')}
        </p>
      </section>

      {/* Приготовление */}
      <section className="mt-7 mb-4">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="dish-prep__heading text-lg font-bold text-ink">Приготовление</h2>
            <p className="mt-0.5 text-xs text-ink-2">
              {full.steps.length} {pluralRu(full.steps.length, 'шаг', 'шага', 'шагов')}
              {dish.timeMin !== undefined ? ` · около ${dish.timeMin} мин` : ''}
            </p>
          </div>
          {!locked && (dish.tier !== 'pro' || proRecipe) && (
            <button
              type="button"
              onClick={() => setCookOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-3.5 py-1.5 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent hover:text-on-accent"
            >
              <CookingPot size={13} />
              На кухню
            </button>
          )}
        </div>
        <ol className="space-y-0">
          {full.steps.map((step, i) => (
            <li key={i} className="dish-prep__step flex gap-3.5 pb-5 last:pb-0">
              <span className="relative z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-bold text-on-accent shadow-[0_6px_14px_rgba(101,163,13,0.22)]">
                {i + 1}
              </span>
              <p className="pt-1.5 text-[0.95rem] leading-relaxed text-ink text-pretty">{step}</p>
            </li>
          ))}
        </ol>
      </section>
        </>
      )}
        </>
      )}
      </div>
      </div>{/* конец двухколоночного грида */}
      {/* Режим готовки: крупный шрифт, таймеры, экран не гаснет.
          Защита пайволла: для закрытых блюд не рендерится, даже если state остался.
          У PRO-блюд — только когда рецепт с сервера уже получен. */}
      {cookOpen && !locked && (dish.tier !== 'pro' || proRecipe) && (
        <CookMode dish={full} onClose={() => setCookOpen(false)} onCooked={handleCookedFromKitchen} />
      )}
      {/* Пикер «В план»: день / приём пищи / недостающие продукты в Покупки */}
      {planOpen && (
        <PlanPicker dish={dish} portions={portions} scale={portions / (dish.servings ?? 1)} onClose={() => setPlanOpen(false)} />
      )}
    </div>
  );
}
