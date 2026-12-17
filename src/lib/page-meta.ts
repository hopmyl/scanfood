/**
 * Динамический title/description/canonical для SPA-страниц.
 * Open Graph у карточки блюда задаёт статическая страница /dish/<id>
 * (сборка gen-dish-pages + share-cards). SPA после гидрации OG не трогает.
 */
export function setPageMeta(opts: {
  title: string;
  description?: string;
  path?: string;
}): () => void {
  const prevTitle = document.title;
  document.title = opts.title;

  const desc = document.querySelector('meta[name="description"]');
  const prevDesc = desc?.getAttribute('content') ?? null;
  if (desc && opts.description) desc.setAttribute('content', opts.description);

  const canonical = document.querySelector('link[rel="canonical"]');
  const prevCanon = canonical?.getAttribute('href') ?? null;
  if (canonical && opts.path) {
    canonical.setAttribute('href', `https://scanrecipe.ru${opts.path}`);
  }

  return () => {
    document.title = prevTitle;
    if (desc && prevDesc != null) desc.setAttribute('content', prevDesc);
    if (canonical && prevCanon != null) canonical.setAttribute('href', prevCanon);
  };
}
