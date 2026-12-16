/**
 * Каноник Robokassa: чек НПД (Робочеки СМЗ), подпись платежа и ResultURL.
 *
 * Живой чекаут сайта этот модуль не вызывает: /api/pay остаётся ЮKassa.
 * Robokassa доступна только на отдельных URL (rewrites, без новой
 * serverless-функции — лимит Hobby 12):
 *   POST /api/pay-robokassa         → создание платежа
 *   GET|POST /api/pay-robokassa-result → ResultURL
 *
 * Подпись платежа (Password#1), Receipt URL-кодируется до включения в строку:
 *   MerchantLogin:OutSum:InvId:Receipt:Password1[:Shp_* по алфавиту]
 * Подпись ResultURL (Password#2):
 *   OutSum:InvId:Password2[:Shp_* по алфавиту]
 *
 * sno в Receipt не передаём: в официальном списке нет «НПД», кабинет
 * «Робочеки СМЗ» подставляет режим сам. tax=none — самозанятый без НДС.
 * payment_object=service, payment_method=full_payment — доступ к сервису.
 *
 * После правок: node scripts/apply-sync.mjs && node scripts/check-api-sync.mjs
 */

//<SYNC:robokassa-core>
import { createHash, timingSafeEqual as rkTimingSafeEqual } from 'node:crypto';

export type RobokassaHashAlgo = 'md5' | 'sha256';

export interface RobokassaReceiptItem {
  name: string;
  quantity: number;
  sum: number;
  payment_method: 'full_payment';
  payment_object: 'service';
  tax: 'none';
}

export interface RobokassaReceipt {
  items: RobokassaReceiptItem[];
}

/** Алгоритм из технастроек магазина. По умолчанию MD5, как у Robokassa. */
export function robokassaHashAlgo(raw: string | undefined | null): RobokassaHashAlgo {
  return (raw ?? '').trim().toLowerCase() === 'sha256' ? 'sha256' : 'md5';
}

export function robokassaDigest(algo: RobokassaHashAlgo, base: string): string {
  return createHash(algo).update(base, 'utf8').digest('hex');
}

/** Сравнение подписей без утечки по времени; регистр hex не важен. */
export function robokassaSignaturesMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected.trim().toLowerCase(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return rkTimingSafeEqual(a, b);
}

/**
 * PHP rawurlencode: пробел → %20, кодируются и символы !'()*~
 * (encodeURIComponent их оставляет). Нужен для Receipt в подписи.
 */
export function robokassaRawUrlEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*~]/g, (ch) => {
    return `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  });
}

/** Имя позиции чека: до 128 символов, без спецсимволов вроде длинного тире. */
export function robokassaReceiptName(description: string): string {
  const cleaned = description
    .replace(/[—–]/g, ' ')
    .replace(/[^0-9A-Za-zА-Яа-яЁё .,-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 128);
  return cleaned || 'Подписка СканРецепт';
}

/** Description платежа Robokassa: до 100 символов, без спецсимволов. */
export function robokassaPaymentDescription(description: string): string {
  return robokassaReceiptName(description).slice(0, 100);
}

/**
 * Чек НПД для Робочеки СМЗ. Одна позиция = один тариф.
 * sum — рубли; 399.00 в JSON станет 399, сумма OutSum при этом «399.00».
 */
export function buildNpdReceipt(description: string, amountKop: number): RobokassaReceipt {
  const sum = Number((amountKop / 100).toFixed(2));
  return {
    items: [
      {
        name: robokassaReceiptName(description),
        quantity: 1,
        sum,
        payment_method: 'full_payment',
        payment_object: 'service',
        tax: 'none',
      },
    ],
  };
}

export function encodeRobokassaReceipt(receipt: RobokassaReceipt): { json: string; encoded: string } {
  const json = JSON.stringify(receipt);
  return { json, encoded: robokassaRawUrlEncode(json) };
}

/** Shp_* в подпись: ключи по алфавиту, вид Shp_key=value. */
export function robokassaShpSignatureParts(params: Record<string, string>): string[] {
  return Object.keys(params)
    .filter((k) => k.startsWith('Shp_') && params[k] !== undefined)
    .sort()
    .map((k) => `${k}=${params[k]}`);
}

export function robokassaPaymentSignatureBase(opts: {
  login: string;
  outSum: string;
  invId: string;
  receiptEncoded: string;
  password1: string;
  shp?: Record<string, string>;
}): string {
  const parts = [opts.login, opts.outSum, opts.invId, opts.receiptEncoded, opts.password1];
  if (opts.shp) parts.push(...robokassaShpSignatureParts(opts.shp));
  return parts.join(':');
}

export function robokassaResultSignatureBase(opts: {
  outSum: string;
  invId: string;
  password2: string;
  shp?: Record<string, string>;
}): string {
  const parts = [opts.outSum, opts.invId, opts.password2];
  if (opts.shp) parts.push(...robokassaShpSignatureParts(opts.shp));
  return parts.join(':');
}

export function signRobokassaPayment(
  algo: RobokassaHashAlgo,
  opts: {
    login: string;
    outSum: string;
    invId: string;
    receiptEncoded: string;
    password1: string;
    shp?: Record<string, string>;
  },
): string {
  return robokassaDigest(algo, robokassaPaymentSignatureBase(opts));
}

export function signRobokassaResult(
  algo: RobokassaHashAlgo,
  opts: {
    outSum: string;
    invId: string;
    password2: string;
    shp?: Record<string, string>;
  },
): string {
  return robokassaDigest(algo, robokassaResultSignatureBase(opts));
}

/** Сумма из ResultURL: тест «399.00», бой «399.000000». */
export function robokassaOutSumMatches(outSum: string, amountKop: number): boolean {
  const paid = Number(String(outSum).replace(',', '.'));
  if (!Number.isFinite(paid)) return false;
  return Math.abs(paid - amountKop / 100) < 0.001;
}

export function robokassaPaymentId(invId: string): string {
  return `rk:${invId}`;
}

export interface RobokassaPayUrlInput {
  login: string;
  invId: string;
  outSum: string;
  description: string;
  email: string;
  receiptEncoded: string;
  signature: string;
  shp: Record<string, string>;
  isTest: boolean;
}

/**
 * Ссылка на оплату. Receipt уже URL-кодирован один раз для подписи;
 * URLSearchParams кодирует его повторно — так требует Robokassa.
 */
export function buildRobokassaPaymentUrl(input: RobokassaPayUrlInput): string {
  const q = new URLSearchParams();
  q.set('MerchantLogin', input.login);
  q.set('OutSum', input.outSum);
  q.set('InvId', input.invId);
  q.set('Description', robokassaPaymentDescription(input.description));
  q.set('Email', input.email);
  q.set('Culture', 'ru');
  q.set('Encoding', 'utf-8');
  q.set('Receipt', input.receiptEncoded);
  q.set('SignatureValue', input.signature);
  for (const key of Object.keys(input.shp).sort()) {
    q.set(key, input.shp[key]);
  }
  if (input.isTest) q.set('IsTest', '1');
  return `https://auth.robokassa.ru/Merchant/Index.aspx?${q.toString()}`;
}
//</SYNC:robokassa-core>
