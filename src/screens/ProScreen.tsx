/**
 * Тарифы PRO (запуск):
 *   Лайт 0 ₽ — 1 скан/нед · PRO 399 ₽/мес или 3 490 ₽/год — 5 скан/нед ·
 *   PRO Семья 1 490 ₽/мес или 12 900 ₽/год — 25 скан/нед, до 5 устройств.
 *
 * Этап 2 (оплата, ЮKassa): кнопка тарифа создаёт платёж (redirect на
 * страницу ЮKassa — карты, SberPay, T-Pay, СБП), после оплаты возвращаемся
 * на /pro?pay=done, тариф включает вебхук payment.succeeded. Пробная неделя
 * при регистрации работает как раньше.
 * Чеки: сейчас оплата через ЮKassa; авточеки «Мой налог» для самозанятых —
 * через Robokassa (Робочеки СМЗ) после активации магазина. Не обещаем
 * авточек на email, пока Robokassa не подключена.
 */
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { setPageMeta } from '../lib/page-meta';
import {
  Baby,
  BarChart3,
  Bell,
  Check,
  ChefHat,
  CookingPot,
  Crown,
  Dumbbell,
  Droplets,
  Heart,
  Infinity as InfinityIcon,
  Loader2,
  Milk,
  Receipt,
  Sparkles,
  Timer,
  Users,
  Wallet,
  WheatOff,
} from 'lucide-react';
import { COLLECTIONS } from '../data/collections';
import { FREE_DISHES_COUNT, PRO_DISHES_COUNT } from '../data/dishes';
import { useAppStore, FREE_SCANS_LIMIT, PRO_SCANS_LIMIT } from '../store/useAppStore';
import { useAuthStore } from '../store/useAuthStore';
import { createPayment, type PayProduct } from '../lib/auth-client';
import { cn, pluralRu } from '../lib/utils';
import { ymGoal } from '../lib/analytics';

const PER_MONTH_PRICE = 399;
const FAMILY_MONTH_PRICE = 1490;
const PRO_YEAR_PRICE = 3490;
const FAMILY_YEAR_PRICE = 12900;

/**
 * Иконки подборок — монохромные SVG вместо эмодзи (баг-репорт 2026-12-05 №2:
 * единый стиль без эмодзи; на /dish и в фильтрах каталога уже чисто).
 */
const COLLECTION_ICONS: Record<string, typeof Baby> = {
  'high-protein': Dumbbell,
  kids: Baby,
  'gluten-free': WheatOff,
  'lactose-free': Milk,
  'low-gi': Droplets,
  budget: Wallet,
  'one-pan': CookingPot,
};

interface Tier {
  id: PayProduct;
  titleRu: string;
  priceRub: number;
  /** Подпись периода у цены: «/мес», «/год» (баг-репорт 2026-12-04 №5) */
  perShort: string;
  perLine: string;
  hit?: boolean;
  noteRu: string;
  oldPrice?: number;
}

const TIERS: Tier[] = [
  {
    id: 'pro_month',
    titleRu: 'PRO Месяц',
    priceRub: PER_MONTH_PRICE,
    perShort: '/мес',
    perLine: `${PER_MONTH_PRICE} ₽ в месяц · ≈ ${Math.round(PER_MONTH_PRICE / 30)} ₽/день`,
    noteRu: 'ИИ-скан, БЖУ и авторские рецепты',
  },
  {
    id: 'pro_year',
    titleRu: 'PRO Год',
    priceRub: PRO_YEAR_PRICE,
    perShort: '/год',
    perLine: `≈ ${Math.round(PRO_YEAR_PRICE / 12)} ₽ в месяц`,
    hit: true,
    oldPrice: PER_MONTH_PRICE * 12,
    noteRu: 'Один платёж за год — без ежемесячных списаний',
  },
  {
    id: 'family_month',
    titleRu: 'PRO Семья',
    priceRub: FAMILY_MONTH_PRICE,
    perShort: '/мес',
    perLine: '25 сканов в неделю · до 5 устройств',
    noteRu: 'Общая Кладовая и синхронный список покупок',
  },
  {
    id: 'family_year',
    titleRu: 'PRO Семья Год',
    priceRub: FAMILY_YEAR_PRICE,
    perShort: '/год',
    perLine: `≈ ${Math.round(FAMILY_YEAR_PRICE / 12)} ₽ в месяц`,
    oldPrice: FAMILY_MONTH_PRICE * 12,
    noteRu: 'Год семейного доступа · до 5 устройств',
  },
];

const FEATURES = [
  {
    icon: InfinityIcon,
    title: 'ИИ-скан продуктов',
    text: `Лайт: ${FREE_SCANS_LIMIT} ${pluralRu(FREE_SCANS_LIMIT, 'скан', 'скана', 'сканов')} в неделю. PRO: ${PRO_SCANS_LIMIT} — холодильник, полка, готовая тарелка`,
  },
  {
    icon: Receipt,
    title: 'Скан чека одним фото',
    text: 'Заносит 15–20 продуктов из бумажного чека прямо в Кладовую. Лайт: 1 раз в неделю',
  },
  {
    icon: Bell,
    title: 'Анти-отходы',
    text: 'Подсказки «испортится завтра — вот 3 ужина» и «Приготовлено», которое само вычитает продукты из запасов',
  },
  {
    icon: CookingPot,
    title: 'Автоплан + авто-корзина',
    text: 'Меню на 7 дней под цель калорий и единый список покупок с вычетом запасов',
  },
  {
    icon: Sparkles,
    title: 'Подборки под цели',
    text: 'Без глютена, без лактозы, низкий ГИ, детское, высокобелковое, до 300 ₽ — открыты всем, авторские блюда внутри — с PRO',
  },
  {
    icon: BarChart3,
    title: 'КБЖУ без размытия',
    text: 'Порции до 12 человек с автопересчётом ингредиентов',
  },
  {
    icon: Timer,
    title: 'Режим готовки',
    text: 'Крупный шрифт, экран не гаснет, таймеры прямо в шагах — доступен на всех открытых рецептах',
  },
  {
    icon: Users,
    title: 'Семейный доступ',
    text: 'Один готовит дома — второй в магазине видит актуальный список',
  },
];

export default function ProScreen() {
  const isPro = useAppStore((s) => s.userProfile.isPro);
  const cookedFromPantry = useAppStore((s) => s.cookedFromPantry);
  const scannedTotal = useAppStore((s) => s.userProfile.scannedTotal);
  // Этап 1.2: источник правды — сервер (пробный/платный тариф), не localStorage
  const authStatus = useAuthStore((s) => s.status);
  const authQuota = useAuthStore((s) => s.quota);
  const refresh = useAuthStore((s) => s.refresh);
  const location = useLocation();

  /** Платёж в процессе (id тарифа) — на кнопке спиннер */
  const [paying, setPaying] = useState<PayProduct | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  /** Возвращение со страницы оплаты (?pay=done) */
  const [doneBanner, setDoneBanner] = useState(false);

  useEffect(() => {
    return setPageMeta({
      title: 'Тарифы PRO — СканРецепт',
      description:
        'PRO 399 ₽/мес, год 3 490 ₽, Семья 1 490 ₽/мес или 12 900 ₽/год. Скан продуктов, Кладовая, КБЖУ.',
      path: '/pro',
    });
  }, []);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('pay') === 'done') {
      setDoneBanner(true);
      // Тариф включает вебхуком: дергаем сервер, чтобы бейдж обновился сразу
      void refresh();
      window.history.replaceState({}, '', location.pathname);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const savedRub = cookedFromPantry * 180;

  /** Чекаут: создаём платёж и уходим на страницу ЮKassa (redirect) */
  const checkout = async (product: PayProduct) => {
    if (paying) return;
    setPaying(product);
    ymGoal('pro_pay_click'); // цель: клик по кнопке тарифа (уход на оплату ЮKassa)
    setPayError(null);
    const res = await createPayment(product);
    setPaying(null);
    if (res.ok) {
      window.location.assign(res.confirmationUrl);
    } else {
      setPayError(res.error);
    }
  };

  /** Подпись бейджа в шапке: пробный PRO с остатком дней */
  const badgeText =
    authStatus === 'authed' && authQuota?.trial?.active
      ? `PRO · пробный (${authQuota.trial.daysLeft} дн.)`
      : isPro
        ? 'PRO активен'
        : authStatus === 'authed'
          ? 'Лайт'
          : 'Гость';

  return (
    <div>
      {/* Шапка */}
      <div className="mb-4 flex items-center justify-between">
        <Link
          to="/"
          aria-label="Назад"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-card text-ink shadow-sm transition-colors hover:bg-soft"
        >
          ←
        </Link>
        <span
          className={cn(
            'flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold',
            isPro ? 'bg-pro/10 text-pro-ink' : 'bg-soft text-ink-2',
          )}
        >
          <Crown size={13} className={cn(isPro && 'fill-current')} />
          {badgeText}
        </span>
      </div>

      <header className="mb-5 text-center">
        <span className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-pro/10 text-pro">
          <Crown size={30} className="fill-current" />
        </span>
        <h1 className="text-xl font-bold tracking-tight text-ink">
          PRO — окупается за первую неделю
        </h1>
        <p className="mx-auto mt-1 max-w-xs text-sm text-ink-2">
          {FREE_DISHES_COUNT} {pluralRu(FREE_DISHES_COUNT, 'блюдо', 'блюда', 'блюд')} каталога —
          бесплатно всегда. PRO добавляет {PRO_DISHES_COUNT} авторских рецептов, {PRO_SCANS_LIMIT}{' '}
          сканов в неделю и автоматику против выброшенной еды. На Лайте скан чека — 1 раз в неделю.
        </p>
      </header>

      {/* Возвращение со страницы оплаты: тариф включает вебхук ЮKassa */}
      {doneBanner && (
        <div
          role="status"
          className="mb-4 rounded-2xl border border-good/30 bg-good/10 px-4 py-3 text-sm font-medium text-ink"
        >
          Спасибо! Платёж принят — лимиты PRO уже применяются. Если что-то не так, напишите на{' '}
          <a href="mailto:support@scanrecipe.ru" className="underline">support@scanrecipe.ru</a>.
        </div>
      )}

      {/* Этап 1.2: гостю — честный CTA на регистрацию (тумблера PRO больше нет) */}
      {authStatus !== 'authed' && (
        <section className="mb-6 rounded-3xl border border-pro/30 bg-card p-4 text-center shadow-sm">
          <p className="flex items-center justify-center gap-1.5 text-sm font-bold text-ink">
            <Crown size={15} className="fill-current text-pro" />
            Вы гость — первая неделя PRO бесплатно
          </p>
          <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-ink-2">
            Аккаунт e-mail + пароль: 7 дней лимитов PRO (5 сканов в неделю,
            скан чека, автоплан), потом — Лайт: 1 скан продуктов и 1 скан чека в неделю.
          </p>
          <Link
            to="/profile"
            className="mt-3 inline-flex items-center justify-center rounded-2xl bg-pro px-5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
          >
            Создать аккаунт
          </Link>
        </section>
      )}

      {/* Калькулятор экономии — продаём цифрой, не словами */}
      <section className="mb-6 rounded-3xl border border-line bg-card p-4 shadow-sm" aria-label="Калькулятор экономии">
        <h2 className="text-sm font-bold text-ink">Сколько вы уже экономите</h2>
        {cookedFromPantry > 0 ? (
          <>
            <p className="mt-1.5 text-2xl font-bold text-good">
              ~{savedRub.toLocaleString('ru-RU')} ₽
              <span className="ml-1 text-sm font-medium text-ink-3">продуктов спасено от порчи</span>
            </p>
            <p className="mt-1 text-xs text-ink-2">
              Приготовлено из запасов: {cookedFromPantry}{' '}
              {pluralRu(cookedFromPantry, 'блюдо', 'блюда', 'блюд')} · {scannedTotal}{' '}
              {pluralRu(scannedTotal, 'скан', 'скана', 'сканов')} камеры. С PRO обычный
              пользователь экономит ~2 400 ₽ в месяц.
            </p>
          </>
        ) : (
          <p className="mt-1.5 text-xs text-ink-2">
            Приготовьте первое блюдо «из запасов» и нажмите «Приготовлено» — посчитаем, сколько
            еды и денег вы спасли от выбрасывания.
          </p>
        )}
      </section>

      {/* Тарифы */}
      <section aria-label="Тарифы">
        <div className="grid gap-2.5">
          {TIERS.map((t) => (
            <div
              key={t.id}
              className={cn(
                'relative rounded-3xl border bg-card p-4 shadow-sm transition-colors',
                t.hit ? 'border-pro/50' : 'border-line',
                paying === t.id && 'ring-2 ring-pro/40',
              )}
            >
              {t.hit && (
                <span className="absolute -top-2.5 left-4 rounded-full bg-pro px-3 py-0.5 text-[11px] font-bold text-white shadow-sm">
                  ХИТ · выгода ≈38%
                </span>
              )}
              <div className="flex items-start justify-between gap-3 pt-1">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-base font-bold text-ink">
                    {t.titleRu}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-2">{t.noteRu}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-lg leading-none font-bold text-ink">
                    {t.priceRub.toLocaleString('ru-RU')} ₽
                    <span className="ml-0.5 text-[11px] font-medium text-ink-3">{t.perShort}</span>
                  </p>
                  {t.oldPrice && (
                    <p className="mt-1 text-[11px] text-ink-3 line-through">
                      {t.oldPrice.toLocaleString('ru-RU')} ₽
                    </p>
                  )}
                  <p className="mt-1 text-[11px] font-medium text-good">{t.perLine}</p>
                </div>
              </div>
              {authStatus !== 'authed' ? (
                <Link
                  to="/profile"
                  className={cn(
                    'mt-3 flex w-full items-center justify-center gap-2 rounded-2xl py-2.5 text-sm font-bold transition-colors',
                    t.hit
                      ? 'bg-pro text-white hover:opacity-90'
                      : 'bg-soft text-ink hover:bg-accent hover:text-on-accent',
                  )}
                >
                  <Crown size={15} className="fill-current" />
                  Создать аккаунт — неделя PRO бесплатно
                </Link>
              ) : paying === t.id ? (
                <button
                  type="button"
                  disabled
                  className="mt-3 flex w-full items-center justify-center gap-2 rounded-2xl bg-pro py-2.5 text-sm font-bold text-white disabled:opacity-70"
                >
                  <Loader2 size={15} className="animate-spin" />
                  Переходим к оплате…
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void checkout(t.id)}
                  className={cn(
                    'mt-3 flex w-full items-center justify-center gap-2 rounded-2xl py-2.5 text-sm font-bold transition-colors',
                    t.hit
                      ? 'bg-pro text-white hover:opacity-90'
                      : 'bg-soft text-ink hover:bg-accent hover:text-on-accent',
                  )}
                >
                  {isPro ? <Check size={15} strokeWidth={3} /> : <Crown size={15} className="fill-current" />}
                  {isPro
                    ? `Продлить — ${t.titleRu.replace('PRO ', '')}`
                    : `Оплатить ${t.titleRu.replace('PRO ', '')}`}
                </button>
              )}
            </div>
          ))}
        </div>
        {payError && (
          <p
            role="alert"
            className="mt-2 rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2 text-center text-[11px] font-medium text-red-500"
          >
            {payError}
          </p>
        )}
        <p className="mt-2.5 text-center text-[11px] leading-relaxed text-ink-3">
          Оплата картой, SberPay, T-Pay или СБП через ЮKassa. Подписка начинается с момента
          оплаты (30/365 дней, см. Оферту). Чек самозанятого (НПД) в «Мой налог» пока
          оформляется вручную — автоматические чеки подключим через Robokassa после
          активации магазина.
        </p>
      </section>

      {/* Лайт как осознанный выбор */}
      <section className="mt-4 rounded-3xl border border-line bg-soft/50 p-4">
        <h2 className="flex items-center gap-1.5 text-sm font-bold text-ink">
          <Heart size={15} className="text-accent" />
          Лайт — бесплатно навсегда
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-ink-2">
          {FREE_DISHES_COUNT} {pluralRu(FREE_DISHES_COUNT, 'блюдо', 'блюда', 'блюд')} домашней
          классики, ручная Кладовая, {FREE_SCANS_LIMIT} {pluralRu(FREE_SCANS_LIMIT, 'скан', 'скана', 'сканов')} камеры, штрих-коды без лимита,
          список покупок и дневник калорий — всё это работает без подписки.
        </p>
      </section>

      {/* Что входит в PRO */}
      <section className="mt-6" aria-label="Что входит в PRO">
        <h2 className="mb-2 text-sm font-bold text-ink">Что входит в PRO</h2>
        <ul className="grid gap-2 sm:grid-cols-2">
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <li key={title} className="flex items-start gap-3 rounded-2xl border border-line bg-card p-3.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
                <Icon size={17} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">{title}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-ink-2">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* Подборки под цели — витрина: открыты всем, замок только на авторских блюдах внутри */}
      <section className="mt-6 mb-4" aria-label="Подборки под цели">
        <h2 className="mb-2 text-sm font-bold text-ink">Подборки под конкретные цели</h2>
        <div className="flex flex-wrap gap-1.5">
          {COLLECTIONS.map((c) => {
            const Icon = COLLECTION_ICONS[c.id] ?? Sparkles;
            return (
              <Link
                key={c.id}
                to={`/?collection=${encodeURIComponent(c.id)}`}
                className="flex items-center gap-1.5 rounded-full border border-line bg-card px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
              >
                <Icon size={13} aria-hidden className="text-ink-2" />
                {c.titleRu}
                <span className="text-ink-3 tabular-nums">{c.ids.size}</span>
              </Link>
            );
          })}
        </div>
        <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-2">
          <ChefHat size={13} className="mt-0.5 shrink-0 text-accent" />
          Подборки видны всем — замков нет. Открываются рецепты внутри: домашняя классика
          бесплатно, авторская коллекция — с PRO.
        </p>
      </section>
    </div>
  );
}
