/**
 * Пишет статическую админку в public/admin/index.html из adminHtml().
 * Страница /admin тогда открывается без ожидания serverless GET /api/admin.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminHtml } from '../api/admin.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public/admin/index.html');
writeFileSync(out, adminHtml());
console.log('wrote', out, Buffer.byteLength(adminHtml()), 'bytes');
