import { Suspense, lazy, useEffect, useRef } from 'react';
import { Routes, Route, useLocation } from 'react-router-dom';
import BottomNav from './components/BottomNav';
import CatalogScreen from './screens/CatalogScreen';
import DishScreen from './screens/DishScreen';
import ScanScreen from './screens/ScanScreen';
import PantryScreen from './screens/PantryScreen';
import ShoppingScreen from './screens/ShoppingScreen';
import FavoritesScreen from './screens/FavoritesScreen';
import DiaryScreen from './screens/DiaryScreen';
import ProfileScreen from './screens/ProfileScreen';
import ProScreen from './screens/ProScreen';
import LegalScreen from './screens/LegalScreen';
import AuthFinishScreen from './screens/AuthFinishScreen';
import AuthResetScreen from './screens/AuthResetScreen';
import SiteFooter from './components/SiteFooter';
import { useAppStore } from './store/useAppStore';
import { ymHit } from './lib/analytics';

const BlogListScreen = lazy(() => import('./screens/BlogListScreen'));
const BlogPostScreen = lazy(() => import('./screens/BlogPostScreen'));

/** При переходе на новый экран скроллим main наверх и шлём просмотр в Метрику */
function ScrollToTop() {
  const { pathname, search } = useLocation();
  const firstRender = useRef(true);
  useEffect(() => {
    // Скролл в main (layout h-dvh), не в window — иначе после правки меню страница «залипает»
    const main = document.querySelector('main');
    if (main) main.scrollTop = 0;
    else window.scrollTo(0, 0);
    // init счётчика сам отправил первый просмотр — hit только на сменах маршрута
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    ymHit(pathname + search);
  }, [pathname, search]);
  return null;
}

export default function App() {
  const theme = useAppStore((s) => s.theme);

  // Тема применяется к <html data-theme="…"> — CSS-переменные переключаются на лету
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="flex h-dvh flex-col bg-app text-ink">
      <ScrollToTop />
      {/*
        Скролл на всю ширину окна (ползунок у края экрана), контент — в max-w колонке.
        Раньше overflow был на max-w main → на десктопе ползунок «посередине».
        Нижнее меню остаётся в dock под скроллом, не поверх текста.
      */}
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1160px] px-4 pt-3 pb-4 sm:px-5 md:px-6">
          <Suspense fallback={<div className="py-12 text-center text-sm text-ink-3">Загрузка…</div>}>
            <Routes>
              <Route path="/" element={<CatalogScreen />} />
              <Route path="/dish/:id" element={<DishScreen />} />
              <Route path="/blog" element={<BlogListScreen />} />
              <Route path="/blog/:slug" element={<BlogPostScreen />} />
              <Route path="/scan" element={<ScanScreen />} />
              <Route path="/pantry" element={<PantryScreen />} />
              <Route path="/shopping" element={<ShoppingScreen />} />
              <Route path="/favorites" element={<FavoritesScreen />} />
              <Route path="/diary" element={<DiaryScreen />} />
              <Route path="/profile" element={<ProfileScreen />} />
              <Route path="/pro" element={<ProScreen />} />
              <Route path="/privacy" element={<LegalScreen doc="privacy" />} />
              <Route path="/offer" element={<LegalScreen doc="offer" />} />
              <Route path="/auth/finish" element={<AuthFinishScreen />} />
              <Route path="/auth/reset" element={<AuthResetScreen />} />
              <Route path="*" element={<CatalogScreen />} />
            </Routes>
          </Suspense>
          <SiteFooter />
        </div>
      </main>
      <BottomNav />
    </div>
  );
}
