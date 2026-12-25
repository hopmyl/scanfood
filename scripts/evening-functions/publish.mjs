#!/usr/bin/env node
/**
 * One-off evening post: functions sheet to @scanrecipe, then pin.
 * Does not change channel name, avatar, or description.
 * Token comes from TG_BOT_TOKEN / scripts/.env and is never printed.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HERE = dirname(fileURLToPath(import.meta.url));
const IMAGE = resolve(HERE, 'scanrecipe-functions.png');
const CAPTION_PATH = resolve(HERE, 'caption.txt');

function loadEnv() {
  const env = {};
  const p = resolve(ROOT, 'scripts/.env');
  if (existsSync(p)) {
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  if (process.env.TG_BOT_TOKEN) env.TG_BOT_TOKEN = process.env.TG_BOT_TOKEN;
  if (process.env.TG_CHANNEL) env.TG_CHANNEL = process.env.TG_CHANNEL;
  if (!env.TG_CHANNEL) env.TG_CHANNEL = '@scanrecipe';
  return env;
}

async function tgJson(token, method, body) {
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) {
        const err = new Error(`Telegram ${method}: ${json.error_code || ''} ${json.description || 'unknown'}`);
        err.code = json.error_code;
        err.description = json.description;
        throw err;
      }
      return json.result;
    } catch (e) {
      lastErr = e;
      const transient = e?.cause?.code === 'ETIMEDOUT' || e?.code === 'ETIMEDOUT' || e?.message === 'fetch failed';
      if (!transient || attempt === 4) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  throw lastErr;
}

function caption() {
  const text = readFileSync(CAPTION_PATH, 'utf8').replace(/\n$/, '');
  if (text.length > 1024) throw new Error(`Caption is ${text.length} chars, limit 1024`);
  if (text.includes('\u2014')) throw new Error('Caption contains an em dash');
  if (!text.includes('https://scanrecipe.ru') && !text.includes('scanrecipe.ru')) {
    throw new Error('Caption missing scanrecipe.ru');
  }
  if (!text.includes('https://dzen.ru/scanrecipe.ru')) throw new Error('Caption missing Dzen link');
  return text;
}

const mode = process.argv[2] || 'check';
const env = loadEnv();
if (!env.TG_BOT_TOKEN) {
  console.error('BLOCKED: TG_BOT_TOKEN is missing');
  process.exit(2);
}

const me = await tgJson(env.TG_BOT_TOKEN, 'getMe', {});
const chat = await tgJson(env.TG_BOT_TOKEN, 'getChat', { chat_id: env.TG_CHANNEL });
const member = await tgJson(env.TG_BOT_TOKEN, 'getChatMember', {
  chat_id: env.TG_CHANNEL,
  user_id: me.id,
});

// Channel pin uses can_edit_messages. can_pin_messages is for groups only.
const rights = {
  status: member.status,
  can_post_messages: member.can_post_messages === true || member.status === 'creator',
  can_edit_messages: member.can_edit_messages === true || member.status === 'creator',
  can_pin_messages: member.can_pin_messages === true,
  can_change_info: member.can_change_info === true || member.status === 'creator',
};
const canPinChannel = rights.can_edit_messages || rights.status === 'creator';
console.log(JSON.stringify({
  bot: me.username,
  channel: chat.username || env.TG_CHANNEL,
  title: chat.title,
  chat_type: chat.type,
  rights,
  can_pin_in_channel: canPinChannel,
}, null, 2));

if (mode === 'check') {
  if (!rights.can_post_messages) {
    console.error('BLOCKED: bot cannot post messages');
    process.exit(3);
  }
  if (!canPinChannel) {
    console.error('BLOCKED: bot cannot pin messages in the channel (needs can_edit_messages)');
    process.exit(4);
  }
  process.exit(0);
}

if (mode === 'edit') {
  if (!rights.can_edit_messages) {
    console.error('BLOCKED: bot cannot edit channel messages');
    process.exit(8);
  }
  const before = await tgJson(env.TG_BOT_TOKEN, 'getChat', { chat_id: env.TG_CHANNEL });
  const pinnedBefore = before.pinned_message?.message_id || null;
  console.log(JSON.stringify({ pinned_before: pinnedBefore }));
  if (pinnedBefore !== 22) {
    console.error(`BLOCKED: pinned_message_id is ${pinnedBefore}, expected 22. No edit.`);
    process.exit(9);
  }
  const text = caption();
  const edited = await tgJson(env.TG_BOT_TOKEN, 'editMessageCaption', {
    chat_id: env.TG_CHANNEL,
    message_id: 22,
    caption: text,
  });
  const after = await tgJson(env.TG_BOT_TOKEN, 'getChat', { chat_id: env.TG_CHANNEL });
  const pinnedAfter = after.pinned_message?.message_id || null;
  console.log(JSON.stringify({
    edited: true,
    message_id: edited.message_id || 22,
    caption_len: text.length,
    pinned_message_id: pinnedAfter,
    url: 'https://t.me/scanrecipe/22',
  }));
  if (pinnedAfter !== 22) {
    console.error(`BLOCKED: edit done, but pinned_message_id is ${pinnedAfter}`);
    process.exit(10);
  }
  process.exit(0);
}

if (mode !== 'publish') {
  console.error('Usage: node scripts/evening-functions/publish.mjs check|publish|edit');
  process.exit(1);
}

if (!rights.can_post_messages) {
  console.error('BLOCKED: bot cannot post messages');
  process.exit(3);
}

const text = caption();
const form = new FormData();
form.append('chat_id', env.TG_CHANNEL);
form.append('caption', text);
form.append('photo', new Blob([readFileSync(IMAGE)], { type: 'image/png' }), 'scanrecipe-functions.png');

let sendJson;
for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    const sendRes = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/sendPhoto`, {
      method: 'POST',
      body: form,
    });
    sendJson = await sendRes.json();
    break;
  } catch (e) {
    const transient = e?.cause?.code === 'ETIMEDOUT' || e?.code === 'ETIMEDOUT' || e?.message === 'fetch failed';
    if (!transient || attempt === 4) {
      console.error(`BLOCKED: sendPhoto network error: ${e.message}`);
      process.exit(5);
    }
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}
if (!sendJson.ok) {
  console.error(`BLOCKED: sendPhoto ${sendJson.error_code || ''} ${sendJson.description || 'unknown'}`);
  process.exit(5);
}

const messageId = sendJson.result.message_id;
const postUrl = `https://t.me/scanrecipe/${messageId}`;
console.log(JSON.stringify({ published: true, message_id: messageId, url: postUrl }));

if (!canPinChannel) {
  console.error('BLOCKED: published, but bot cannot pin messages in the channel (needs can_edit_messages)');
  process.exit(4);
}

try {
  await tgJson(env.TG_BOT_TOKEN, 'pinChatMessage', {
    chat_id: env.TG_CHANNEL,
    message_id: messageId,
    disable_notification: false,
  });
} catch (e) {
  console.error(`BLOCKED: published ${postUrl}, pin failed: ${e.description || e.message}`);
  process.exit(6);
}

const after = await tgJson(env.TG_BOT_TOKEN, 'getChat', { chat_id: env.TG_CHANNEL });
const pinnedId = after.pinned_message?.message_id || null;
console.log(JSON.stringify({ pinned: pinnedId === messageId, pinned_message_id: pinnedId, url: postUrl }));
if (pinnedId !== messageId) {
  console.error('BLOCKED: pin call returned, but channel pin is a different message');
  process.exit(7);
}
