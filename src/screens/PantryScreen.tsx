import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock, Check, CookingPot, PackageOpen, Plus, X } from 'lucide-react';
import { SHELF_POOL } from '../data/dishes';
import { coveredBy, emojiFor, matchDishes, useFreshPantry } from '../lib/match';
import DishCard from '../components/DishCard';
import SiteHeader from '../components/SiteHeader';
import { useAppStore } from '../store/useAppStore';
import { cn, daysLeft, isoInDays, pluralRu } from '../lib/utils';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** ISO «YYYY-MM-DD» → «ДД.ММ.ГГГГ» (пустая строка, если ISO нет) */
function isoToRu(iso: string): string {
  const m = ISO_DATE_RE.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

/**
 * «ДД.ММ.ГГГГ» → ISO «YYYY-MM-DD» или null.
 * Баг-репорт 2026-12-05 №3: нативный <input type="date"> в части браузеров
 * показывает маску mm/dd/yyyy — заменили на явный русский формат с маской.
 * Календарные несуществующие даты (31.02) отсекаются через Date-проверку.
 */
function parseRuDate(text: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/**
 * Чип «Скоро испортится»: просрочено / сегодня / завтра / «3 дня» / «12 дней».
 * Баг-репорт 2026-12-06 №1: pluralRu возвращает только форму слова («дня»),
 * без числа — в чип выводилось «Молоко ·  дня». Число подставляем здесь.
 */
function expiryChip(days: number): string {
  if (days < 0) return 'просрочено';
  if (days === 0) return 'сегодня';
  if (days === 1) return 'завтра';
  return `${days} ${pluralRu(days, 'день', 'дня', 'дней')}`;
}

/** Маска ввода: цифры → «ДД.ММ.ГГГГ», точки расставляются сами */
function maskRuDate(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  let out = digits.slice(0, 2);
  if (digits.length > 2) out += `.${digits.slice(2, 4)}`;
  if (digits.length > 4) out += `.${digits.slice(4, 8)}`;
  return out;
}

/**
 * Плитка продукта в запасах (дизайн «Спокойный планировщик»):
 * нейтральная карточка вместо «баночки» — эмодзи-пиктограмма продукта,
 * название, точка срока годности, кнопка удаления.
 */
function ProductTile({
  name,
  expiresIn,
  onRemove,
  onSetExpiry,
}: {
  name: string;
  expiresIn: number | null;
  onRemove: () => void;
  onSetExpiry: () => void;
}) {
  const emoji = emojiFor(name);
  const dotClass =
    expiresIn === null
      ? null
      : expiresIn < 0
        ? 'bg-red-500'
        : expiresIn <= 1
          ? 'bg-red-400'
          : expiresIn <= 7
            ? 'bg-amber-400'
            : 'bg-emerald-400';
  const dotLabel =
    expiresIn === null
      ? ''
      : expiresIn < 0
        ? 'Просрочено'
        : expiresIn === 0
          ? 'Истекает сегодня'
          : expiresIn === 1
            ? 'Истекает завтра'
            : `Осталось ${expiresIn} дн.`;

  return (
    <div className="group relative w-[74px]">
      <button
        type="button"
        onClick={onSetExpiry}
        aria-label={`Срок годности «${name}»`}
        className="relative flex w-full flex-col items-center rounded-xl border border-line bg-card px-1.5 pt-2.5 pb-1.5 transition-colors hover:border-ink-3/60"
      >
        <span
          aria-hidden
          className="flex h-9 w-9 items-center justify-center rounded-full bg-soft text-lg leading-none"
        >
          {emoji}
        </span>
        {/* Фиксированный слот под 2 строки: плитки строго одинаковые,
            длинные названия («Крабовые палочки») переносятся, а не обрезаются */}
        <span className="mt-1.5 flex h-[22px] w-full items-center justify-center">
          <span title={name} className="line-clamp-2 text-center text-[9px] leading-[1.25] font-medium text-ink-2">
            {name}
          </span>
        </span>
        {dotClass && (
          <span
            title={`Срок годности: ${dotLabel}`}
            className={cn('absolute top-1.5 right-1.5 h-2 w-2 rounded-full', dotClass)}
          />
        )}
      </button>
      {/* убрать из запасов */}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Убрать «${name}» из запасов`}
        className="absolute -top-1.5 -right-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-card text-ink-3 opacity-80 transition-all hover:text-ink group-hover:opacity-100"
      >
        <X size={11} strokeWidth={3} />
      </button>
    </div>
  );
}

export default function PantryScreen() {
  const pantry = useAppStore((s) => s.pantry);
  const pantryExpiry = useAppStore((s) => s.pantryExpiry);
  const setPantryExpiry = useAppStore((s) => s.setPantryExpiry);
  const addToPantry = useAppStore((s) => s.addToPantry);
  const removeFromPantry = useAppStore((s) => s.removeFromPantry);

  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const [addedNames, setAddedNames] = useState<string[]>([]);
  /** Продукт, для которого открыт диалог срока годности */
  const [expiryFor, setExpiryFor] = useState<string | null>(null);
  /** Черновик даты в русском формате ДД.ММ.ГГГГ (в стор пишем ISO «YYYY-MM-DD») */
  const [expiryRu, setExpiryRu] = useState('');

  const fresh = useFreshPantry();
  const match = useMemo(() => {
    const result = matchDishes(fresh);
    const expired = pantry.filter((name) => !fresh.includes(name));
    if (expired.length === 0) return result;
    // Просроченный продукт уже в кладовой: не предлагаем «добавить» его ещё раз
    return {
      ...result,
      missingGroups: result.missingGroups.filter((g) => !coveredBy(g.ingredient, expired)),
    };
  }, [fresh, pantry]);

  // Панель «Пополнить» открывается под списком запасов — прокатываем к ней,
  // иначе пользователь не видит отклик (баг-репорт 26.11)
  useEffect(() => {
    if (pickerOpen) {
      pickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [pickerOpen]);

  /** Скоропорт: продукт → дней осталось (только <= 7 дней, сортировка по срочности) */
  const expiringSoon = useMemo(
    () =>
      Object.entries(pantryExpiry)
        .filter(([name]) => pantry.includes(name))
        .map(([name, iso]) => ({ name, days: daysLeft(iso) }))
        .filter((e): e is { name: string; days: number } => e.days !== null && e.days <= 7)
        .sort((a, b) => a.days - b.days),
    [pantryExpiry, pantry],
  );

  /** Блюда из запасов, в которых участвует скоропорт */
  const useFirstDishes = useMemo(() => {
    const soon = new Set(expiringSoon.filter((e) => e.days >= 0).map((e) => e.name.toLowerCase()));
    if (soon.size === 0) return [];
    return match.canCook
      .filter((d) => d.ingredients.some((i) => soon.has(i.name.toLowerCase())))
      .slice(0, 4);
  }, [match, expiringSoon]);

  const openExpiryDialog = (name: string) => {
    setExpiryFor(name);
    setExpiryRu(isoToRu(pantryExpiry[name] ?? ''));
  };

  const saveExpiry = () => {
    if (!expiryFor) return;
    setPantryExpiry(expiryFor, parseRuDate(expiryRu) || undefined);
    setExpiryFor(null);
  };

  const suggestable = SHELF_POOL.filter((p) => !pantry.includes(p));

  const addMissing = (ingredient: string) => {
    addToPantry([ingredient]);
    setAddedNames((prev) => [...prev, ingredient]);
  };

  return (
    <div>
      {/* Компактная шапка сайта: логотип + статус тарифа */}
      <SiteHeader />
      <header className="mb-3">
        <h1 className="text-xl font-bold tracking-tight text-ink">Кладовая</h1>
        <p className="text-xs text-ink-2 tabular-nums">
          {pantry.length === 0
            ? 'Запасы пусты — добавьте продукты, чтобы подобрать рецепты'
            : pantry.length <= 2
              ? `${pantry.length} ${pluralRu(pantry.length, 'продукт', 'продукта', 'продуктов')} — пример; пополните кладовую для подбора`
              : `${pantry.length} ${pluralRu(pantry.length, 'продукт', 'продукта', 'продуктов')} в запасах — из них подбираются рецепты`}
        </p>
      </header>

      {/* ===== Продукты в запасах ===== */}
      <section
        className="rounded-2xl border border-line bg-card p-3.5"
        aria-label="Продукты в запасах"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-ink">
            <PackageOpen size={15} className="text-accent-ink" />
            Продукты в запасах
          </h2>
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            className="flex items-center gap-1 rounded-full bg-accent px-3 py-1.5 text-[11px] font-bold text-on-accent transition-colors hover:bg-accent-strong"
          >
            <Plus size={12} strokeWidth={3} />
            Пополнить
          </button>
        </div>

        <div className="mt-3 flex flex-wrap gap-2.5">
          {pantry.length > 0 ? (
            pantry.map((name) => (
              <ProductTile
                key={name}
                name={name}
                expiresIn={pantryExpiry[name] ? daysLeft(pantryExpiry[name]) : null}
                onRemove={() => removeFromPantry(name)}
                onSetExpiry={() => openExpiryDialog(name)}
              />
            ))
          ) : (
            <p className="w-full rounded-xl border border-dashed border-line bg-soft/50 px-4 py-6 text-center text-sm text-ink-2">
              Пока нет продуктов в запасах — пополните их кнопкой «Пополнить»
            </p>
          )}
        </div>
      </section>

      {/* ===== Пополнить: сразу под запасами, чтобы добавление было видно без прокрутки ===== */}
      {pickerOpen && (
        <section
          ref={pickerRef}
          className="mt-3 rounded-2xl border border-line bg-card p-3.5"
        >
          <p className="mb-2 text-xs font-semibold text-ink-2">Нажмите на продукт, чтобы добавить:</p>
          <div className="flex flex-wrap gap-1.5">
            {suggestable.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => addToPantry([p])}
                className="rounded-full border border-line bg-soft px-2.5 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent-ink"
              >
                {p}
              </button>
            ))}
            {suggestable.length === 0 && (
              <p className="text-xs text-ink-3">Все продукты из подборки уже в запасах</p>
            )}
          </div>
        </section>
      )}

      {/* Подсказка про сроки, пока ни один не указан — иначе фичу не найти */}
      {pantry.length > 0 && Object.keys(pantryExpiry).length === 0 && (
        <p className="mt-2 text-center text-[11px] text-ink-2">
          Нажмите на продукт и укажите срок годности — подскажем, что приготовить раньше остального
        </p>
      )}

      {/* ===== Диалог срока годности ===== */}
      {expiryFor && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 pb-24 sm:items-center sm:pb-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpiryFor(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Срок годности: ${expiryFor}`}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setExpiryFor(null);
            }}
            className="w-full max-w-sm rounded-3xl border border-line bg-card p-5 shadow-xl"
          >
            <h3 className="text-base font-bold text-ink">Срок годности: {expiryFor}</h3>
            <p className="mt-1 text-xs text-ink-2">
              Когда продукт испортится — подскажем, что из него приготовить
            </p>
            <input
              type="text"
              value={expiryRu}
              onChange={(e) => setExpiryRu(maskRuDate(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (expiryRu.trim() === '' || parseRuDate(expiryRu))) saveExpiry();
                if (e.key === 'Escape') setExpiryFor(null);
              }}
              inputMode="numeric"
              autoComplete="off"
              maxLength={10}
              placeholder="ДД.ММ.ГГГГ"
              aria-label="Срок годности в формате ДД.ММ.ГГГГ"
              autoFocus
              className={cn(
                'mt-3 w-full rounded-2xl border bg-soft px-4 py-3 text-sm tabular-nums text-ink outline-none focus:border-accent',
                expiryRu.trim() !== '' && !parseRuDate(expiryRu) ? 'border-red-400' : 'border-line',
              )}
            />
            <p
              className={cn(
                'mt-1 text-[11px] leading-snug',
                expiryRu.trim() !== '' && !parseRuDate(expiryRu) ? 'font-medium text-red-500' : 'text-ink-3',
              )}
            >
              {expiryRu.trim() !== '' && !parseRuDate(expiryRu)
                ? 'Такой даты не существует — проверьте день и месяц'
                : 'Введите дату в формате ДД.ММ.ГГГГ — например 07.12.2026'}
            </p>
            {/* Быстрые пресеты — на телефоне/date-пикере долго возиться руками */}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                { d: 0, l: 'Сегодня' },
                { d: 3, l: '3 дня' },
                { d: 7, l: 'Неделя' },
                { d: 14, l: '2 недели' },
                { d: 30, l: 'Месяц' },
              ].map((p) => (
                <button
                  type="button"
                  key={p.d}
                  onClick={() => setExpiryRu(isoToRu(isoInDays(p.d)))}
                  className="rounded-full border border-line bg-soft px-3 py-1.5 text-xs font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent-ink"
                >
                  {p.l}
                </button>
              ))}
            </div>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={saveExpiry}
                disabled={expiryRu.trim() !== '' && !parseRuDate(expiryRu)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-accent py-3 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-strong disabled:opacity-50"
              >
                <Check size={15} strokeWidth={3} />
                Сохранить
              </button>
              {pantryExpiry[expiryFor] && (
                <button
                  type="button"
                  onClick={() => {
                    setPantryExpiry(expiryFor, undefined);
                    setExpiryFor(null);
                  }}
                  className="rounded-2xl border border-line bg-card px-4 py-3 text-sm font-semibold text-ink-2 transition-colors hover:text-ink"
                >
                  Убрать
                </button>
              )}
              <button
                type="button"
                onClick={() => setExpiryFor(null)}
                aria-label="Закрыть"
                className="flex h-11 w-11 items-center justify-center rounded-2xl border border-line bg-card text-ink-2 transition-colors hover:text-ink"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== Скоро испортится ===== */}
      {expiringSoon.length > 0 && (
        <section className="mt-3 rounded-2xl border border-amber-300/60 bg-amber-50 p-3.5 dark:border-amber-500/30 dark:bg-amber-950/30">
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-amber-900 dark:text-amber-200">
            <AlarmClock size={16} />
            Скоро испортится
          </h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {expiringSoon.map((e) => (
              <button
                key={e.name}
                type="button"
                onClick={() => openExpiryDialog(e.name)}
                className={cn(
                  'rounded-full px-2.5 py-1.5 text-xs font-semibold tabular-nums',
                  e.days < 0
                    ? 'bg-red-500 text-white'
                    : e.days <= 1
                      ? 'bg-red-400 text-white'
                      : 'bg-amber-400 text-amber-950',
                )}
              >
                {e.name}
                {` · ${expiryChip(e.days)}`}
              </button>
            ))}
          </div>
          {expiringSoon.some((e) => e.days < 0) && (
            <p className="mt-2 text-xs text-amber-900/90 dark:text-amber-200/90">
              Просроченные продукты в подборе рецептов не участвуют.
            </p>
          )}
          {useFirstDishes.length > 0 && (
            <p className="mt-2 text-xs text-amber-900/90 dark:text-amber-200/90">
              Приготовьте из этого:{' '}
              {useFirstDishes.map((d, i) => (
                <span key={d.id}>
                  {i > 0 && ', '}
                  <Link
                    to={`/dish/${d.id}`}
                    className="font-semibold underline decoration-amber-500/50 underline-offset-2 transition-colors hover:text-amber-700 dark:hover:text-amber-100"
                  >
                    {d.nameRu}
                  </Link>
                </span>
              ))}
            </p>
          )}
          <p className="mt-1.5 text-[11px] text-amber-900/60 dark:text-amber-200/60">
            Нажмите на продукт в запасах, чтобы указать срок годности
          </p>
        </section>
      )}

      {/* ===== Что приготовить из запасов ===== */}
      <section className="mt-6">
        <h2 className="mb-1 flex items-center gap-2 text-base font-bold text-ink">
          <CookingPot size={18} className="text-good" />
          Из запасов можно приготовить
        </h2>
        <p className="mb-3 text-xs text-ink-2">
          Считаются продукты в запасах и базовые специи с маслом
        </p>

        {match.canCook.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {match.canCook.map((dish, i) => (
              // Жадная загрузка (баг-репорт 2026-12-06): блок стоит ниже секций запасов —
              // lazy-карточки висели серыми заглушками, пока пользователь не доскроллит.
              // Первые 9 грузим сразу с высоким приоритетом, как на главной (/),
              // остальным хватит обычного lazy при прокрутке.
              <DishCard key={dish.id} dish={dish} eager={i < 9} />
            ))}
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed border-line px-4 py-4 text-center text-xs text-ink-2">
            Пока ни одного полного совпадения — добавьте что-то из подсказок ниже
          </p>
        )}

        {match.missingGroups.length > 0 && (
          <div className="mt-5">
            <h3 className="mb-2 text-sm font-bold text-ink">Не хватает одного продукта</h3>
            <div className="space-y-2.5">
              {match.missingGroups.slice(0, 6).map((g) => {
                const added = addedNames.includes(g.ingredient);
                return (
                  <div
                    key={g.ingredient}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-card p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-ink">Добавьте: {g.ingredient}</p>
                      <p className="mt-0.5 text-xs text-ink-2 tabular-nums">
                        откроется {g.dishes.length}{' '}
                        {pluralRu(g.dishes.length, 'рецепт', 'рецепта', 'рецептов')}:{' '}
                        {g.dishes
                          .slice(0, 2)
                          .map((d) => d.nameRu)
                          .join(', ')}
                        {g.dishes.length > 2 ? '…' : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => addMissing(g.ingredient)}
                      className={cn(
                        'flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold transition-colors',
                        added ? 'bg-good/10 text-good' : 'bg-accent text-on-accent hover:bg-accent-strong',
                      )}
                    >
                      {added ? <Check size={12} strokeWidth={3} /> : <Plus size={12} />}
                      {added ? 'В запасах' : 'В запасы'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
