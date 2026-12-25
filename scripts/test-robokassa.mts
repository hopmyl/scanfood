/**
 * Локальная проверка Receipt и подписей Robokassa без сети и без секретов магазина.
 * Запуск: node --experimental-strip-types --no-warnings scripts/test-robokassa.mts
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildNpdReceipt,
  buildRobokassaPaymentUrl,
  encodeRobokassaReceipt,
  robokassaOutSumMatches,
  robokassaPaymentSignatureBase,
  robokassaRawUrlEncode,
  robokassaResultSignatureBase,
  robokassaSignaturesMatch,
  signRobokassaPayment,
  signRobokassaResult,
} from '../server/robokassa-core.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`ok  ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

const receipt = buildNpdReceipt('СканРецепт PRO — подписка на 1 месяц', 39900);
const item = receipt.items[0];
check('receipt has one item', receipt.items.length === 1);
check('receipt omits sno so cabinet SMZ applies', !('sno' in receipt));
check('tax none for NPD', item.tax === 'none');
check('payment_object service', item.payment_object === 'service');
check('payment_method full_payment', item.payment_method === 'full_payment');
check('sum is 399 rubles', item.sum === 399);
check('item name has no em dash', !item.name.includes('—') && item.name.includes('СканРецепт PRO'));

const { json, encoded } = encodeRobokassaReceipt(receipt);
check('receipt json is compact', json === JSON.stringify(receipt) && !json.includes('\n'));
check('receipt json keeps cyrillic', json.includes('СканРецепт'));
check(
  'encoded receipt is rawurlencoded json',
  encoded === robokassaRawUrlEncode(json) && encoded.startsWith('%7B') && !encoded.includes('{'),
);
check('tilde and star would be encoded', robokassaRawUrlEncode("~*'") === '%7E%2A%27');

const login = 'scanrecipe-demo';
const password1 = 'pass-one-not-a-secret';
const password2 = 'pass-two-not-a-secret';
const outSum = '399.00';
const invId = '42';
const shp = { Shp_uid: 'user-uuid-1', Shp_product: 'pro_month' };

const payBase = robokassaPaymentSignatureBase({
  login,
  outSum,
  invId,
  receiptEncoded: encoded,
  password1,
  shp,
});
check(
  'payment signature base uses urlencoded Receipt and sorted Shp',
  payBase === `${login}:${outSum}:${invId}:${encoded}:${password1}:Shp_product=pro_month:Shp_uid=user-uuid-1`,
);
check('payment signature does not use raw json Receipt', !payBase.includes(json));

const paySig = signRobokassaPayment('md5', {
  login,
  outSum,
  invId,
  receiptEncoded: encoded,
  password1,
  shp,
});
const paySigExpected = createHash('md5').update(payBase, 'utf8').digest('hex');
check('payment md5 matches independent hash', paySig === paySigExpected);
check('payment signature is hex', /^[0-9a-f]{32}$/.test(paySig));

const resultBase = robokassaResultSignatureBase({ outSum: '399.000000', invId, password2, shp });
check(
  'result signature base is OutSum:InvId:Password2:Shp',
  resultBase === `399.000000:${invId}:${password2}:Shp_product=pro_month:Shp_uid=user-uuid-1`,
);
const resultSig = signRobokassaResult('md5', { outSum: '399.000000', invId, password2, shp });
check(
  'result signature verifies',
  robokassaSignaturesMatch(resultSig.toUpperCase(), signRobokassaResult('md5', { outSum: '399.000000', invId, password2, shp })),
);
check(
  'wrong password2 is rejected',
  !robokassaSignaturesMatch(
    resultSig,
    signRobokassaResult('md5', { outSum: '399.000000', invId, password2: 'other', shp }),
  ),
);
check(
  'tampered Shp_uid is rejected',
  !robokassaSignaturesMatch(
    resultSig,
    signRobokassaResult('md5', {
      outSum: '399.000000',
      invId,
      password2,
      shp: { ...shp, Shp_uid: 'someone-else' },
    }),
  ),
);

check('live OutSum 399.000000 matches 39900 kop', robokassaOutSumMatches('399.000000', 39900));
check('test OutSum 399.00 matches 39900 kop', robokassaOutSumMatches('399.00', 39900));
check('wrong amount is rejected', !robokassaOutSumMatches('1.00', 39900));

const url = buildRobokassaPaymentUrl({
  login,
  invId,
  outSum,
  description: 'СканРецепт PRO — подписка на 1 месяц',
  email: 'buyer@example.com',
  receiptEncoded: encoded,
  signature: paySig,
  shp,
  isTest: false,
});
const parsed = new URL(url);
check('pay url host is Robokassa', parsed.origin === 'https://auth.robokassa.ru');
check('pay url carries buyer email', parsed.searchParams.get('Email') === 'buyer@example.com');
check('pay url carries once-encoded Receipt value', parsed.searchParams.get('Receipt') === encoded);
check('pay url does not enable test mode by default', parsed.searchParams.get('IsTest') === null);
check('pay url signature matches', parsed.searchParams.get('SignatureValue') === paySig);

const paySrc = readFileSync(resolve(root, 'api/pay.ts'), 'utf8');
const webhookSrc = readFileSync(resolve(root, 'api/pay-webhook.ts'), 'utf8');
const clientSrc = readFileSync(resolve(root, 'src/lib/auth-client.ts'), 'utf8');
const proSrc = readFileSync(resolve(root, 'src/screens/ProScreen.tsx'), 'utf8');
check('live /api/pay still creates YooKassa payment', paySrc.includes('https://api.yookassa.ru/v3/payments'));
check('client checkout posts /api/pay-robokassa', clientSrc.includes("postAuth('/api/pay-robokassa'"));
check('client checkout no longer posts /api/pay', !clientSrc.includes("postAuth('/api/pay'"));
check('live Pro copy names Robokassa', proSrc.includes('через Robokassa'));
check('live Pro copy no longer names YooKassa cashier', !proSrc.includes('через ЮKassa'));
check('robokassa result answers OKInvId', webhookSrc.includes('OK${invId}'));
check('missing robokassa secrets fail closed', paySrc.includes('robokassa_not_configured'));

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall robokassa receipt and signature checks passed');
