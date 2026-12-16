/**
 * SPA-фолбэк после vite build:
 *   — dist/404.html = копия index.html (SPA-фолбэк для необслуженных путей).
 *   — HTTP 200 для /dish/:id — dist/dish/<id>.html, clean URL на GitHub Pages (gen-dish-pages.mjs).
 *   — public/_redirects уже копируется Vite в dist (Cloudflare/Netlify → 200).
 */
import { copyFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const index = resolve(root, 'dist/index.html');
const out404 = resolve(root, 'dist/404.html');

if (!existsSync(index)) {
  console.error('[postbuild-spa] нет dist/index.html — сначала vite build');
  process.exit(1);
}
copyFileSync(index, out404);
console.log('[postbuild-spa] dist/404.html ← index.html (GitHub Pages SPA fallback)');
