import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Clock, ScanLine } from 'lucide-react';
import { BLOG_POSTS } from '../data/blog-posts.generated';
import { DISHES } from '../data/dishes';

const MONTHS_RU = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

function formatDateRu(dateKey: string): string {
  const m = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateKey;
  return `${Number(m[3])} ${MONTHS_RU[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

export default function BlogPostScreen() {
  const { slug } = useParams<{ slug: string }>();
  const post = BLOG_POSTS.find((p) => p.slug === slug);

  if (!post) {
    return (
      <div className="mx-auto max-w-2xl py-8 text-center">
        <h1 className="text-lg font-bold text-ink">Статья не найдена</h1>
        <p className="mt-2 text-sm text-ink-2">
          Возможно, она ещё не опубликована или была перенесена.
        </p>
        <Link
          to="/blog"
          className="mt-4 inline-flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-medium text-on-accent"
        >
          <ArrowLeft size={16} />
          Все статьи
        </Link>
      </div>
    );
  }

  const related = post.relatedDishes
    .map((id) => DISHES.find((d) => d.id === id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d));

  return (
    <article className="mx-auto max-w-2xl">
      <div className="mb-4 flex items-center gap-2">
        <Link
          to="/blog"
          aria-label="Назад к списку статей"
          className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-card text-ink shadow-sm transition-colors hover:bg-soft"
        >
          <ArrowLeft size={20} />
        </Link>
        <Link to="/blog" className="text-xs font-medium text-ink-2 hover:text-ink">
          Все статьи блога
        </Link>
      </div>

      <header>
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-3">
          <span>{formatDateRu(post.date)}</span>
          <span>·</span>
          <span className="inline-flex items-center gap-1">
            <Clock size={13} />
            {post.readTime} мин чтения
          </span>
        </div>
        <h1 className="text-2xl font-bold leading-tight tracking-tight text-ink sm:text-[26px]">
          {post.title}
        </h1>
        {post.tags.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {post.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-soft px-2.5 py-0.5 text-[11px] font-medium text-ink-2"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </header>

      <div className="mt-5 overflow-hidden rounded-2xl border border-line bg-soft">
        <img
          src={`${import.meta.env.BASE_URL}${post.cover.replace(/^\//, '')}`}
          alt={post.title}
          className="aspect-[16/10] w-full object-cover"
        />
      </div>

      <div
        className="mt-6 space-y-4 text-[15px] leading-relaxed text-ink-2 [&_a]:text-accent-ink [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:rounded-r-xl [&_blockquote]:border-l-4 [&_blockquote]:border-accent [&_blockquote]:bg-soft [&_blockquote]:px-4 [&_blockquote]:py-2 [&_blockquote]:text-ink [&_h2]:mt-7 [&_h2]:text-lg [&_h2]:font-bold [&_h2]:text-ink [&_h3]:mt-5 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-ink [&_li]:mt-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-semibold [&_strong]:text-ink [&_ul]:list-disc [&_ul]:pl-5"
        dangerouslySetInnerHTML={{ __html: post.html }}
      />

      {related.length > 0 && (
        <section className="mt-8 border-t border-line pt-6">
          <h2 className="mb-3 text-base font-bold text-ink">Рецепты из этой статьи</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {related.map((dish) => (
              <Link
                key={dish.id}
                to={`/dish/${dish.id}`}
                className="overflow-hidden rounded-xl border border-line bg-card transition-shadow hover:shadow-sm"
              >
                <div className="aspect-[4/3] bg-soft">
                  <img
                    src={`${import.meta.env.BASE_URL}${dish.image.replace(/^\//, '')}`}
                    alt={dish.nameRu}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="p-2.5">
                  <p className="line-clamp-2 text-xs font-medium text-ink">{dish.nameRu}</p>
                  <p className="mt-0.5 text-[11px] text-ink-3">
                    {dish.timeMin ? `~${dish.timeMin} мин · ` : ''}
                    {dish.kcal} ккал
                  </p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="mt-8 flex flex-col items-start justify-between gap-3 rounded-2xl border border-line bg-accent-soft p-5 sm:flex-row sm:items-center">
        <div>
          <p className="text-sm font-semibold text-ink">Что приготовить из того, что есть дома?</p>
          <p className="mt-0.5 text-xs text-ink-2">
            Сфотографируйте продукты в холодильнике - СканРецепт подберёт подходящие рецепты.
          </p>
        </div>
        <Link
          to="/scan"
          className="inline-flex shrink-0 items-center gap-2 rounded-full bg-accent px-4 py-2 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90"
        >
          <ScanLine size={15} />
          Сканировать продукты
        </Link>
      </div>
    </article>
  );
}
