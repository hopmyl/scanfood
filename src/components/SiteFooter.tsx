import { Link } from 'react-router-dom';

/**
 * Футер сайта (аудит 2026-12-02): ссылки на юрдокументы и контакт поддержки.
 * Нужен для модерации ЮKassa и соответствия 152-ФЗ.
 * Решение владельца 2026-12-03: в контактах — только почта (support@, не info@ — спам)
 * и ссылка на Telegram-канал; личных данных в футере нет.
 */
export default function SiteFooter() {
  return (
    <footer className="mt-10 border-t border-line pt-4 text-center text-[11px] leading-relaxed text-ink-3">
      <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <Link to="/blog" className="underline decoration-line underline-offset-2 transition-colors hover:text-ink">
          Блог
        </Link>
        <Link to="/offer" className="underline decoration-line underline-offset-2 transition-colors hover:text-ink">
          Оферта
        </Link>
        <Link to="/privacy" className="underline decoration-line underline-offset-2 transition-colors hover:text-ink">
          Политика конфиденциальности
        </Link>
        <a
          href="mailto:support@scanrecipe.ru"
          className="underline decoration-line underline-offset-2 transition-colors hover:text-ink"
        >
          support@scanrecipe.ru
        </a>
        <a
          href="https://t.me/scanrecipe"
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-line underline-offset-2 transition-colors hover:text-ink"
        >
          Telegram-канал
        </a>
        <a
          href="https://dzen.ru/scanrecipe.ru"
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-line underline-offset-2 transition-colors hover:text-ink"
        >
          Дзен
        </a>
      </p>
      <p className="mt-1">© 2026 СканРецепт — рецепты из ваших продуктов</p>
    </footer>
  );
}
