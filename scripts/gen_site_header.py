"""Генерирует src/components/SiteHeader.tsx — единая шапка с инлайн-SVG логотипа.
Пути берутся из download/logo/final/scanrecipe-logo.svg; navy-слой красится
через currentColor (тёмная тема), шляпа белая и штрих-код терракотовый — фикс."""
import re

svg = open('/home/z/my-project/download/logo/final/scanrecipe-logo.svg').read()
paths = re.findall(r'<path d="([^"]+)" fill="(#\w+)"[^>]*/>', svg)
assert len(paths) == 3, f"ожидали 3 пути, нашли {len(paths)}"
by_fill = {f: d for d, f in paths}
HAT = by_fill['#FFFFFF']
NAVY = by_fill['#1B3858']
BARCODE = by_fill['#D26040']

TPL = '''/**
 * Единая шапка сайта (баг-репорт 2026-12-04, п.3): слева — логотип (SVG-марка,
 * инлайн; navy-слой через currentColor, чтобы работал в тёмной теме), справа —
 * статус тарифа. Показывается на всех вкладках: Каталог, Скан, Кладовая,
 * Покупки, Дневник, Избранное, Профиль.
 *
 * Единая логика бейджа: Гость / Лайт / PRO·пробный (N дн.) / PRO, клик -> /pro.
 */
import { Link } from 'react-router-dom';
import { Crown } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useAuthStore } from '../store/useAuthStore';
import { cn } from '../lib/utils';

/** Единый бейдж тарифа (источник правды — сервер, этап 1.2) */
export function usePlanBadge(): { label: string; pro: boolean } {
  const authed = useAuthStore((s) => s.status) === 'authed';
  const quota = useAuthStore((s) => s.quota);
  const isProLocal = useAppStore((s) => s.userProfile.isPro);
  if (!authed) return { label: 'Гость', pro: false };
  const trial = quota?.trial;
  if (trial?.active) return { label: `PRO · пробный (${trial.daysLeft} дн.)`, pro: true };
  const pro = quota ? quota.plan !== 'lite' : isProLocal;
  return { label: quota?.planLabel ?? (pro ? 'PRO' : 'Лайт'), pro };
}

export default function SiteHeader({ tagline }: { tagline?: string }) {
  const { label, pro } = usePlanBadge();
  return (
    <header className="mb-4 flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <svg viewBox="0 0 1024 1024" aria-hidden="true" className="h-9 w-9 shrink-0 text-ink">
          <path d="__HAT__" fill="#FFFFFF" fillRule="evenodd" />
          <path d="__NAVY__" fill="currentColor" fillRule="evenodd" />
          <path d="__BARCODE__" fill="#D26040" fillRule="evenodd" />
        </svg>
        <div className="min-w-0">
          {tagline ? (
            <h1 className="text-lg leading-tight font-bold tracking-tight text-ink">
              <Link to="/" className="transition-colors hover:text-accent">СканРецепт</Link>
            </h1>
          ) : (
            <Link to="/" className="block text-lg leading-tight font-bold tracking-tight text-ink transition-colors hover:text-accent">
              СканРецепт
            </Link>
          )}
          {tagline && <p className="text-xs text-ink-2">{tagline}</p>}
        </div>
      </div>
      <Link
        to="/pro"
        aria-label="Текущий тариф — перейти к тарифам PRO"
        title="Перейти к тарифам"
        className={cn(
          'flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition-opacity hover:opacity-80',
          pro ? 'bg-pro/10 text-pro-ink' : 'bg-soft text-ink-2',
        )}
      >
        <Crown size={13} className={cn(pro && 'fill-current')} />
        {label}
      </Link>
    </header>
  );
}
'''

out = TPL.replace('__HAT__', HAT).replace('__NAVY__', NAVY).replace('__BARCODE__', BARCODE)
open('/home/z/my-project/src/components/SiteHeader.tsx', 'w').write(out)
print('SiteHeader.tsx записан, байт:', len(out))
