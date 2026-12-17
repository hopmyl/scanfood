import { Link } from 'react-router-dom';
import { Heart, LayoutGrid } from 'lucide-react';
import { DISHES } from '../data/dishes';
import DishCard from '../components/DishCard';
import SiteHeader from '../components/SiteHeader';
import { useAppStore } from '../store/useAppStore';
import { pluralRu } from '../lib/utils';

export default function FavoritesScreen() {
  const favorites = useAppStore((s) => s.favorites);

  const favDishes = DISHES.filter((d) => favorites.includes(d.id));

  return (
    <div>
      {/* Единая шапка сайта: логотип + статус тарифа (баг-репорт 2026-12-04 №3) */}
      <SiteHeader />
      <header className="mb-3">
        <h1 className="text-xl font-bold tracking-tight text-ink">Избранное</h1>
        <p className="text-xs text-ink-2">
          {favDishes.length > 0
            ? `${favDishes.length} ${pluralRu(favDishes.length, 'рецепт', 'рецепта', 'рецептов')} в избранном`
            : 'Сохраняйте рецепты одним нажатием'}
        </p>
      </header>

      {/* ---------- Избранные рецепты ---------- */}
      {favDishes.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
          {favDishes.map((dish) => (
            <DishCard key={dish.id} dish={dish} />
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center rounded-2xl border border-dashed border-line bg-soft/50 py-10 text-center">
          <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
            <Heart size={24} />
          </span>
          <p className="text-sm font-medium text-ink">Пока пусто</p>
          <p className="mt-1 text-xs text-ink-2">Нажмите на сердечко на карточке блюда</p>
        </div>
      )}

      {/* Пустое избранное ведёт в каталог: сердечко на карточке кладёт рецепт сюда */}
      {favDishes.length === 0 && (
        <Link
          to="/"
          className="mt-6 flex items-center justify-center gap-2 rounded-2xl border border-line bg-card py-3 text-sm font-semibold text-ink transition-colors hover:bg-soft"
        >
          <LayoutGrid size={17} className="text-accent" />
          К каталогу
        </Link>
      )}
    </div>
  );
}
