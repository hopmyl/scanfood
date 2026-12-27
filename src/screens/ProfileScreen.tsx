import { Link } from 'react-router-dom';
import {
  BarChart3,
  ChefHat,
  ChevronRight,
  CookingPot,
  Crown,
  Heart,
  Infinity as InfinityIcon,
  Palette,
  Receipt,
  ScanLine,
  Sparkles,
  Timer,
  Users,
} from 'lucide-react';
import AccountSection from '../components/AccountSection';
import SiteHeader from '../components/SiteHeader';
import CabinetSection from '../components/CabinetSection';
import InstallApp from '../components/InstallApp';
import { useAppStore, FREE_SCANS_LIMIT, FREE_RECEIPT_SCANS_LIMIT, PRO_SCANS_LIMIT, FAMILY_SCANS_LIMIT, type ThemeId } from '../store/useAppStore';
import { useAuthStore } from '../store/useAuthStore';
import { cn, pluralRu } from '../lib/utils';

const THEMES: Array<{ id: ThemeId; labelRu: string; bg: string; accent: string; ring: string }> = [
  { id: 'light', labelRu: 'Светлая', bg: '#FDF9F3', accent: '#EA580C', ring: '#E9E1D5' },
  { id: 'dark', labelRu: 'Тёмная', bg: '#14110E', accent: '#F97316', ring: '#332B23' },
  { id: 'burgundy', labelRu: 'Бордо', bg: '#241019', accent: '#E8536B', ring: '#482936' },
  { id: 'forest', labelRu: 'Лесная', bg: '#101B14', accent: '#5CBF7A', ring: '#273A2C' },
  { id: 'ocean', labelRu: 'Океан', bg: '#0E1722', accent: '#38BDF8', ring: '#24374A' },
];

export default function ProfileScreen() {
  // ✅ Подписки на примитивы — селектор возвращает число/boolean, ререндер гарантирован
  const isPro = useAppStore((s) => s.userProfile.isPro);
  const scannedTotal = useAppStore((s) => s.userProfile.scannedTotal);
  const scansLeft = useAppStore((s) => s.userProfile.scansLeft);
  const favoritesCount = useAppStore((s) => s.favorites.length);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const cookedFromPantry = useAppStore((s) => s.cookedFromPantry);
  // Этап 1.2: тариф и остаток — только с сервера (пробный/платный), не из localStorage
  const authStatus = useAuthStore((s) => s.status);
  const authQuota = useAuthStore((s) => s.quota);
  const anonQuotaLeft = useAuthStore((s) => s.anonQuota?.left ?? 1);

  /** Остаток сканов для плитки статистики: серверная квота или гостевая демо-квота */
  const scansLeftDisplay = authStatus === 'authed' ? (authQuota?.left ?? 0) : anonQuotaLeft;

  const stats = [
    { label: 'Сканирований', value: String(scannedTotal), icon: ScanLine },
    { label: 'Осталось сканов', value: String(scansLeftDisplay), icon: ScanLine },
    { label: 'В избранном', value: String(favoritesCount), icon: Heart },
  ];

  const proBenefits = [
    {
      icon: InfinityIcon,
      title: 'ИИ-скан + чек одним фото',
      text: `Лайт: ${FREE_SCANS_LIMIT} ${pluralRu(FREE_SCANS_LIMIT, 'скан', 'скана', 'сканов')} продуктов и ${FREE_RECEIPT_SCANS_LIMIT} скан чека в неделю. PRO: ${PRO_SCANS_LIMIT} сканов в неделю и чек одним фото — 15–20 продуктов сразу в Кладовую`,
    },
    {
      icon: CookingPot,
      title: 'Анти-отходы',
      text: '«Приготовлено» само вычитает продукты из Кладовой, подсказки про то, что портится',
    },
    {
      icon: Users,
      title: 'Автоплан + авто-корзина',
      text: 'Меню на 7 дней под цель калорий и единый список покупок с вычетом запасов',
    },
    {
      icon: Sparkles,
      title: 'Подборки под цели',
      text: 'Высокобелковое, детское, без глютена/лактозы, низкий ГИ, ужин до 300 ₽',
    },
    {
      icon: BarChart3,
      title: 'КБЖУ и порции до 12 человек',
      text: 'КБЖУ без размытия, порции до 12 человек с автопересчётом ингредиентов',
    },
    {
      icon: Timer,
      title: 'Режим готовки',
      text: 'Крупный шрифт, экран не гаснет, таймеры прямо в шагах рецепта — доступен на всех открытых рецептах',
    },
    {
      icon: Receipt,
      title: 'Семейный доступ (Семья)',
      text: `${FAMILY_SCANS_LIMIT} сканов в неделю · до 5 устройств: общая Кладовая и синхронный список покупок`,
    },
  ];

  return (
    <div>
      {/* Шапка профиля */}
      {/* Единая шапка сайта: логотип + статус тарифа (баг-репорт 2026-12-04 №3) */}
      <SiteHeader />
      <div className="mb-5 flex items-center gap-4">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-accent to-accent-strong text-on-accent shadow-md shadow-accent/25">
          <ChefHat size={30} />
        </span>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-ink">Гурман</h1>
          <span
            className={cn(
              'mt-1 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
              isPro ? 'bg-pro/10 text-pro-ink' : 'bg-soft text-ink-2',
            )}
          >
            <Crown size={12} className={cn(isPro && 'fill-current')} />
            {authStatus === 'authed'
              ? authQuota?.trial?.active
                ? 'PRO · пробный'
                : isPro
                  ? 'PRO-подписка'
                  : 'Тариф Лайт'
              : 'Гость'}
          </span>
        </div>
      </div>

      {/* Статистика */}
      <div className="mb-6 grid grid-cols-3 gap-2.5">
        {stats.map(({ label, value, icon: Icon }) => (
          <div key={label} className="rounded-2xl border border-line bg-card p-3 text-center">
            <Icon size={16} className="mx-auto mb-1.5 text-accent" />
            <p className="text-lg leading-none font-bold text-ink">{value}</p>
            <p className="mt-1 text-[10px] leading-tight text-ink-2">{label}</p>
          </div>
        ))}
      </div>

      {/* ===== Ярлык на рабочий стол / домашний экран (PWA, запрос владельца 2026-12-06) ===== */}
      <InstallApp />

      {/* ===== Аккаунт (этап 1): вход/регистрация, тариф, остаток недельных сканов ===== */}
      <AccountSection />

      {/* ===== Личный кабинет (этап 3): Семья, Уведомления, Безопасность — только вошедшим ===== */}
      <CabinetSection />

      {/* ===== Статус тарифа — только с сервера (этап 1.2), тумблера больше нет ===== */}
      <section
        aria-label="Статус тарифа"
        className="mb-4 rounded-2xl border border-line bg-card p-4 shadow-sm"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Crown
                size={15}
                className={cn(isPro ? 'text-pro' : 'text-ink-3', isPro && 'fill-current')}
              />
              {authStatus === 'authed' && authQuota?.trial?.active
                ? `Пробный PRO · осталось ${authQuota.trial.daysLeft} дн.`
                : isPro
                  ? 'PRO активен'
                  : 'Тариф Лайт'}
            </p>
            <p className="mt-0.5 text-xs text-ink-2">
              {authStatus === 'authed' && authQuota
                ? `Осталось ${authQuota.left} из ${authQuota.limit} сканов на этой неделе${authQuota.resetsAt ? ` · обновится ${new Date(authQuota.resetsAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}` : ''}`
                : 'Гость: 1 бесплатный скан в неделю — аккаунт даёт неделю PRO бесплатно'}
            </p>
          </div>
          <Link
            to="/pro"
            className="shrink-0 rounded-full bg-soft px-3.5 py-1.5 text-[11px] font-semibold text-ink transition-colors hover:text-accent"
          >
            Тарифы
          </Link>
        </div>
      </section>

      {/* ===== Калькулятор экономии — продаём PRO цифрой ===== */}
      <section
        aria-label="Калькулятор экономии"
        className="mb-4 rounded-2xl border border-good/30 bg-good/5 p-4 shadow-sm"
      >
        <p className="text-sm font-bold text-ink">Калькулятор экономии</p>
        {cookedFromPantry > 0 ? (
          <>
            <p className="mt-1 text-2xl font-bold text-good">
              ~{(cookedFromPantry * 180).toLocaleString('ru-RU')} ₽{' '}
              <span className="text-sm font-medium text-ink-3">продуктов спасено от порчи</span>
            </p>
            <p className="mt-1 text-xs text-ink-2">
              Приготовлено из запасов: {cookedFromPantry}{' '}
              {pluralRu(cookedFromPantry, 'блюдо', 'блюда', 'блюд')} — оценка ~180 ₽ продуктов на
              порцию. После такой цифры подписку отменять жалко.
            </p>
          </>
        ) : (
          <p className="mt-1 text-xs text-ink-2">
            Готовьте «из запасов» и нажимайте «Приготовлено» — посчитаем, сколько еды и денег вы
            спасли от выбрасывания.
          </p>
        )}
      </section>

      {/* ===== Блок тарифов PRO ===== */}
      <section
        aria-label="Тарифы PRO"
        className="mb-4 rounded-2xl border border-pro/30 bg-card p-4 shadow-sm"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
              <Crown
                size={15}
                className={cn('text-pro', isPro && 'fill-current')}
              />
              Тарифы PRO
            </p>
            <p className="mt-0.5 text-xs text-ink-2">
              {isPro
                ? 'Подписка активна — всё уже открыто'
                : 'PRO — 399 ₽/мес · год — 3 490 ₽ (≈291 ₽/мес) · Семья — 1 490 ₽/мес (12 900 ₽/год)'}
            </p>
          </div>
          <Link
            to="/pro"
            className="flex shrink-0 items-center gap-1 rounded-full bg-pro px-3.5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90"
          >
            Открыть
            <ChevronRight size={13} />
          </Link>
        </div>
      </section>

      {/* ===== Оформление: 5 тем ===== */}
      <section className="mb-6" aria-label="Оформление">
        <h2 className="mb-2 flex items-center gap-2 text-sm font-bold text-ink">
          <Palette size={15} className="text-accent" />
          Оформление
        </h2>
        <div className="grid grid-cols-5 gap-2">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTheme(t.id)}
              aria-pressed={theme === t.id}
              aria-label={`Тема «${t.labelRu}»`}
              className={cn(
                'flex flex-col items-center gap-1.5 rounded-2xl border-2 p-1.5 transition-all',
                theme === t.id ? 'border-accent bg-accent-soft' : 'border-transparent hover:bg-soft',
              )}
            >
              <span
                className="flex h-10 w-full items-center justify-center rounded-xl"
                style={{ backgroundColor: t.bg, boxShadow: `inset 0 0 0 1px ${t.ring}` }}
              >
                <span
                  className="h-4 w-4 rounded-full"
                  style={{ backgroundColor: t.accent }}
                />
              </span>
              <span
                className={cn(
                  'text-[10px] font-medium',
                  theme === t.id ? 'text-accent' : 'text-ink-2',
                )}
              >
                {t.labelRu}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* ===== Разделы ===== */}
      <section className="mb-6" aria-label="Разделы">
        <h2 className="mb-2 text-sm font-bold text-ink">Разделы</h2>
        <Link
          to="/favorites"
          className="flex items-center justify-between rounded-2xl border border-line bg-card px-4 py-3.5 transition-colors hover:bg-soft"
        >
          <span className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Heart size={18} />
            </span>
            <span className="text-sm font-medium text-ink">
              Избранное
              {favoritesCount > 0 && (
                <>
                  {' '}
                  <span className="ml-0.5 text-xs font-normal text-ink-2">({favoritesCount})</span>
                </>
              )}
            </span>
          </span>
          <ChevronRight size={18} className="text-ink-3" />
        </Link>
      </section>

      {/* Преимущества PRO */}
      <section className="mb-6">
        <h2 className="mb-2 text-sm font-bold text-ink">Что даёт PRO</h2>
        <ul className="space-y-2">
          {proBenefits.map(({ icon: Icon, title, text }) => (
            <li
              key={title}
              className="flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
                <Icon size={18} />
              </span>
              <div>
                <p className="text-sm font-medium text-ink">{title}</p>
                <p className="text-xs text-ink-2">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

    </div>
  );
}
