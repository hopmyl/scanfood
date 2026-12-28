import { Link } from 'react-router-dom';
import { ArrowLeft, BookOpen, Clock } from 'lucide-react';
import { BLOG_POSTS } from '../data/blog-posts.generated';

const MONTHS_RU = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

function formatDateRu(dateKey: string): string {
  const m = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateKey;
  return `${Number(m[3])} ${MONTHS_RU[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

export default function BlogListScreen() {
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-4 flex items-center gap-3">
        <Link
          to="/"
          aria-label="Назад в каталог"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-card text-ink shadow-sm transition-colors hover:bg-soft"
        >
          <ArrowLeft size={20} />
        </Link>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-ink">Блог СканРецепт</h1>
          <p className="text-xs text-ink-3">Статьи о готовке, продуктах и быстрых ужинах</p>
        </div>
      </div>

      {BLOG_POSTS.length === 0 ? (
        <div className="rounded-2xl border border-line bg-card p-8 text-center">
          <BookOpen className="mx-auto mb-3 text-ink-3" size={32} />
          <p className="text-sm font-medium text-ink">Скоро здесь появятся первые статьи</p>
          <p className="mt-1 text-xs text-ink-2">
            А пока загляните в <Link to="/" className="text-accent-ink underline">каталог рецептов</Link>.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {BLOG_POSTS.map((post) => (
            <Link
              key={post.slug}
              to={`/blog/${post.slug}`}
              className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-card transition-shadow hover:shadow-md"
            >
              <div className="aspect-[16/10] w-full overflow-hidden bg-soft">
                <img
                  src={`${import.meta.env.BASE_URL}${post.cover.replace(/^\//, '')}`}
                  alt={post.title}
                  loading="lazy"
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                />
              </div>
              <div className="flex flex-1 flex-col p-4">
                <div className="mb-1.5 flex items-center gap-2 text-[11px] text-ink-3">
                  <span>{formatDateRu(post.date)}</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock size={12} />
                    {post.readTime} мин
                  </span>
                </div>
                <h2 className="text-base font-semibold leading-snug text-ink group-hover:text-accent-ink">
                  {post.title}
                </h2>
                <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-ink-2">
                  {post.description}
                </p>
                {post.tags.length > 0 && (
                  <div className="mt-auto flex flex-wrap gap-1.5 pt-3">
                    {post.tags.slice(0, 3).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-soft px-2 py-0.5 text-[10px] font-medium text-ink-2"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
