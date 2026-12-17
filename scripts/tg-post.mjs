#!/usr/bin/env node
/**
 * Постинг в Telegram-канал СканРецепт через Bot API (без зависимостей).
 *
 * Токен и канал хранятся в scripts/.env (в git не попадает, см. .gitignore):
 *   TG_BOT_TOKEN=123456789:AA...токен из @BotFather
 *   TG_CHANNEL=@scanrecipe
 *
 * Использование:
 *   node scripts/tg-post.mjs test                       - проверка доступа (диагностический пост)
 *   node scripts/tg-post.mjs text "<html>"              - текстовый пост (parse_mode=HTML)
 *   node scripts/tg-post.mjs photo <jpg> "<html>"       - фото с подписью (лимит 1024 символа)
 *   node scripts/tg-post.mjs poll "Вопрос?" "В1" "В2"   - опрос (2-10 вариантов)
 *
 * Стиль TG: без длинного тире (—) и прочих нейронных tells (см. tg-content.mjs / preferences).
 * Токен никогда не печатается; из ответа API показывается только ok/description.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function loadTgEnv() {
  const env = {};
  const p = resolve(ROOT, 'scripts/.env');
  if (existsSync(p)) {
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  // Секреты CI / окружение имеют приоритет над файлом
  if (process.env.TG_BOT_TOKEN) env.TG_BOT_TOKEN = process.env.TG_BOT_TOKEN;
  if (process.env.TG_CHANNEL) env.TG_CHANNEL = process.env.TG_CHANNEL;
  // Канал по умолчанию - https://t.me/scanrecipe
  if (!env.TG_CHANNEL) env.TG_CHANNEL = '@scanrecipe';
  return env;
}

async function tgApi(method, body) {
  const env = loadTgEnv();
  if (!env.TG_BOT_TOKEN || !env.TG_CHANNEL) {
    throw new Error('Нет TG_BOT_TOKEN или TG_CHANNEL в scripts/.env');
  }
  const res = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TG_CHANNEL, ...body }),
  });
  const json = await res.json();
  if (!json.ok) {
    throw new Error(`Telegram ${method}: ${json.error_code || ''} ${json.description || 'unknown'}`);
  }
  return json.result;
}

/** Текстовый пост, html=true включает parse_mode HTML */
export async function sendText(text, { html = true, silent = false } = {}) {
  return tgApi('sendMessage', {
    text,
    parse_mode: html ? 'HTML' : undefined,
    disable_notification: silent,
  });
}

/** Фото с подписью (подпись <= 1024 символов для Telegram) */
export async function sendPhoto(imagePath, caption = '', { html = true } = {}) {
  const buf = readFileSync(resolve(ROOT, imagePath));
  const form = new FormData();
  form.append('chat_id', loadTgEnv().TG_CHANNEL);
  if (caption) {
    form.append('caption', caption.slice(0, 1024));
    if (html) form.append('parse_mode', 'HTML');
  }
  const lower = String(imagePath).toLowerCase();
  const mime = lower.endsWith('.png') ? 'image/png' : 'image/jpeg';
  const filename = mime === 'image/png' ? 'photo.png' : 'photo.jpg';
  form.append('photo', new Blob([buf], { type: mime }), filename);
  const env = loadTgEnv();
  const res = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/sendPhoto`, {
    method: 'POST',
    body: form,
  });
  const json = await res.json();
  if (!json.ok) {
    throw new Error(`Telegram sendPhoto: ${json.error_code || ''} ${json.description || 'unknown'}`);
  }
  return json.result;
}

/** Описание канала, до 255 символов. Нужны права админа can_change_info. */
export async function setChatDescription(description) {
  return tgApi('setChatDescription', { description: String(description).slice(0, 255) });
}

export async function getChat() {
  return tgApi('getChat', {});
}

/** Опрос: question <= 255 символов, 2-10 вариантов */
export async function sendPoll(question, options, { silent = false } = {}) {
  if (!Array.isArray(options) || options.length < 2 || options.length > 10) {
    throw new Error('Опрос: нужно 2-10 вариантов');
  }
  return tgApi('sendPoll', {
    question: question.slice(0, 255),
    options: options.map((o) => String(o).slice(0, 100)),
    is_anonymous: false,
    disable_notification: silent,
  });
}

// --- CLI (только при прямом запуске, не при import) ---
import { pathToFileURL } from 'node:url';
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (!isMain) {
  // импортирован как модуль (tg-content.mjs) - CLI не выполняем
} else {
  await cliMain();
}

async function cliMain() {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (cmd === 'test') {
      const r = await sendText(
        '<b>СканРецепт</b> - тестовый пост.\nКанал подключён, посты работают. Скоро здесь будут рецепты дня.',
      );
      console.log(`OK: message_id=${r.message_id}, дата=${new Date(r.date * 1000).toISOString()}`);
    } else if (cmd === 'text') {
      const r = await sendText(args[0] || '');
      console.log(`OK: message_id=${r.message_id}`);
    } else if (cmd === 'photo') {
      const r = await sendPhoto(args[0], args.slice(1).join(' '));
      console.log(`OK: message_id=${r.message_id}`);
    } else if (cmd === 'poll') {
      const r = await sendPoll(args[0], args.slice(1));
      console.log(`OK: poll_id=${r.poll.id}, вопрос="${r.poll.question}"`);
    } else {
      console.log('Команды: test | text "<html>" | photo <jpg> "<html>" | poll "Вопрос?" "В1" "В2" ...');
      process.exit(1);
    }
  } catch (e) {
    console.error('ОШИБКА:', e.message);
    process.exit(2);
  }
}
