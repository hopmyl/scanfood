import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import { Home, NotebookPen, PackageOpen, ScanLine, ShoppingCart, User } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';

const items = [
  { to: '/', label: 'Каталог', icon: Home },
  { to: '/pantry', label: 'Кладовая', icon: PackageOpen },
  { to: '/shopping', label: 'Покупки', icon: ShoppingCart, badge: true },
  { to: '/scan', label: 'Скан', icon: ScanLine, center: true },
  { to: '/diary', label: 'Дневник', icon: NotebookPen },
  { to: '/profile', label: 'Профиль', icon: User },
];

/**
 * Парящая капсула-навигация по центру (дизайн «Спокойный планировщик»):
 * blur(12px) + белый фон 92% + граница 1px + мягкая тень.
 * Центральная кнопка «Скан» — оливковый круг с белой иконкой.
 *
 * Баг-репорт 2026-12-05 №1: при прокрутке контент уходил прямо под капсулу —
 * добавили полупрозрачную градиентную подложку цвета фона под капсулой
 * (контент «растворяется», а не обрезается кромкой) и чуть уплотнили
 * капсулу на десктопе (md: иконки/круг поменьше).
 */
export default function BottomNav() {
  const shoppingList = useAppStore((s) => s.shoppingList);
  const toBuy = useMemo(() => shoppingList.filter((i) => !i.done).length, [shoppingList]);

  return (
    <>
      {/* Подложка-градиент под капсулой: скроллируемый контент плавно тает у нижней кромки */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-x-0 bottom-0 z-30 h-20 bg-gradient-to-t from-app via-app/80 to-transparent"
      />
      <nav
        className="fixed inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-40 mx-auto w-fit max-w-[calc(100vw-1rem)]"
        aria-label="Основная навигация"
      >
        <div className="flex items-end justify-around gap-0.5 rounded-full border border-line bg-card/90 px-1.5 py-1.5 shadow-[0_10px_36px_rgba(41,37,36,0.16),0_2px_8px_rgba(41,37,36,0.08)] backdrop-blur-xl max-[389px]:gap-0">
          {items.map(({ to, label, icon: Icon, center, badge }) =>
            center ? (
              <NavLink key={to} to={to} className="flex flex-col items-center gap-0.5 px-1.5" title={label}>
                {({ isActive }) => (
                  <>
                    <span
                      className={cn(
                        '-mt-6 flex h-13 w-13 items-center justify-center rounded-full border-4 border-app shadow-md transition-colors md:-mt-5 md:h-11 md:w-11 md:border-[3px]',
                        isActive
                          ? 'bg-accent text-on-accent shadow-accent/30'
                          : 'bg-accent-strong text-on-accent shadow-accent/20',
                      )}
                    >
                      <Icon size={22} strokeWidth={2.2} className="h-[22px] w-[22px] md:h-5 md:w-5" />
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
                    'relative flex min-w-[52px] max-[389px]:min-w-0 flex-col items-center gap-0.5 rounded-full px-2 max-[389px]:px-1 py-1.5 text-[10px] max-[389px]:text-[9px] font-medium transition-colors md:min-w-[46px] md:px-1.5 md:py-1',
                    isActive ? 'bg-soft text-accent-ink' : 'text-ink-3 hover:text-ink-2',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon size={19} strokeWidth={isActive ? 2.3 : 2} className="h-[19px] w-[19px] md:h-[17px] md:w-[17px]" />
                    <span className="max-[339px]:hidden">{label}</span>
                    {badge && toBuy > 0 && (
                      <span className="absolute top-0 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-pro px-1 text-[10px] font-semibold text-white tabular-nums">
                        {toBuy}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            ),
          )}
        </div>
      </nav>
    </>
  );
}
