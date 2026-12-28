import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import { BookOpen, Home, NotebookPen, PackageOpen, ScanLine, ShoppingCart, User } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';

const items = [
  { to: '/', label: 'Каталог', icon: Home },
  { to: '/pantry', label: 'Кладовая', icon: PackageOpen },
  { to: '/shopping', label: 'Покупки', icon: ShoppingCart, badge: true },
  { to: '/scan', label: 'Скан', icon: ScanLine, center: true },
  { to: '/diary', label: 'Дневник', icon: NotebookPen },
  { to: '/blog', label: 'Блог', icon: BookOpen },
  { to: '/profile', label: 'Профиль', icon: User },
];

/**
 * Капсула-навигация в нижней зоне layout (не fixed поверх контента):
 * blur + белый фон 92% + граница + мягкая тень.
 * Центральная кнопка «Скан» — оливковый круг с белой иконкой.
 *
 * Правка 2026-12-10: капсула больше не position:fixed и без градиентной
 * подложки — иначе перекрывала футер/текст на /offer, /dish, /profile.
 * Сидит в dock App.tsx под скроллируемым main: меню всегда видно,
 * контент уходит вверх, а не под панель.
 */
export default function BottomNav() {
  const shoppingList = useAppStore((s) => s.shoppingList);
  const favoritesCount = useAppStore((s) => s.favorites.length);
  const toBuy = useMemo(() => shoppingList.filter((i) => !i.done).length, [shoppingList]);

  return (
    <nav
      className="shrink-0 bg-app px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] pt-2"
      aria-label="Основная навигация"
    >
      <div className="mx-auto flex w-fit max-w-[calc(100vw-1rem)] items-end justify-around gap-0.5 rounded-full border border-line bg-card/90 px-1 py-1 shadow-[0_10px_36px_rgba(41,37,36,0.16),0_2px_8px_rgba(41,37,36,0.08)] backdrop-blur-xl max-[389px]:gap-0">
        {items.map(({ to, label, icon: Icon, center, badge }) =>
          center ? (
            <NavLink key={to} to={to} className="flex flex-col items-center gap-0.5 px-1.5" title={label}>
              {({ isActive }) => (
                <>
                  <span
                    className={cn(
                      '-mt-5 flex h-12 w-12 items-center justify-center rounded-full border-4 border-app shadow-md transition-colors md:-mt-4 md:h-10 md:w-10 md:border-[3px]',
                      isActive
                        ? 'bg-accent text-on-accent shadow-accent/30'
                        : 'bg-accent-strong text-on-accent shadow-accent/20',
                    )}
                  >
                    <Icon size={21} strokeWidth={2.2} className="h-[21px] w-[21px] md:h-[18px] md:w-[18px]" />
                  </span>
                  <span className={cn('text-[10px] font-medium max-[389px]:text-[9px] max-[339px]:hidden', isActive ? 'text-accent-ink' : 'text-ink-3')}>{label}</span>
                </>
              )}
            </NavLink>
          ) : (
            <NavLink
              key={to}
              to={to}
              title={label}
              className={({ isActive }) =>
                cn(
                  'relative flex min-w-[48px] max-[419px]:min-w-0 flex-col items-center gap-0.5 rounded-full px-2 max-[419px]:px-1.5 max-[389px]:px-1 py-1 text-[10px] max-[389px]:text-[9px] font-medium transition-colors md:min-w-[46px] md:px-1.5 md:py-0.5',
                  isActive ? 'bg-soft text-accent-ink' : 'text-ink-3 hover:text-ink-2',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <Icon size={18} strokeWidth={isActive ? 2.3 : 2} className="h-[18px] w-[18px] md:h-4 md:w-4" />
                  <span className="max-[339px]:hidden">{label}</span>
                  {badge && toBuy > 0 && (
                    <span className="absolute top-0 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-pro px-1 text-[10px] font-semibold text-white tabular-nums">
                      {toBuy}
                    </span>
                  )}
                  {to === '/profile' && favoritesCount > 0 && (
                    <span
                      className="absolute top-1 right-2 h-2 w-2 rounded-full bg-accent"
                      aria-label="Есть избранные рецепты"
                    />
                  )}
                </>
              )}
            </NavLink>
          ),
        )}
      </div>
    </nav>
  );
}
