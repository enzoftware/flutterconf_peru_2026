import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paymentOptions, selectedPaymentOption, paymentQR } from './payment-links.ts';

test('each bank option uses its exact provider-supplied link for the same coupon', () => {
  const banks = ['yape', 'bcp', 'interbank', 'bbva', 'scotiabank'];
  const bank_deeplinks = Object.fromEntries(banks.map((bank) => [bank, `https://360pay.pe/l/synthetic_coupon/${bank}`]));
  const options = paymentOptions({ bank_deeplinks });
  assert.deepEqual(options.map((option) => option.id), banks);
  assert.deepEqual(options.map((option) => option.mode), ['qr', 'qr', 'qr', 'steps', 'steps']);
  for (const option of options) {
    assert.equal(option.url, bank_deeplinks[option.id]);
    if (option.mode === 'qr') assert.match(paymentQR(option.url!), /^data:image\/svg\+xml;charset=utf-8,/);
  }
});

test('Scotiabank remains available by code when its direct link is null; no link is invented', () => {
  const bcp = 'https://360pay.pe/l/synthetic_coupon/bcp';
  const options = paymentOptions({ payment_url: 'https://360pay.pe/p/synthetic_coupon', bank_deeplinks: { bcp, yape: null, scotiabank: null } });
  assert.deepEqual(options, [{ id: 'bcp', label: 'BCP', mode: 'qr', url: bcp }, { id: 'scotiabank', label: 'Scotiabank', mode: 'steps', url: null }]);
  assert.deepEqual(selectedPaymentOption(options, 'scotiabank'), { id: 'scotiabank', label: 'Scotiabank', mode: 'steps', url: null });
});

test('BBVA and Scotiabank use guided code payments even without app links', () => {
  const options = paymentOptions({ bank_deeplinks: { bbva: null, scotiabank: null } });
  assert.deepEqual(options.map(({ id, mode, url }) => ({ id, mode, url })), [
    { id: 'bbva', mode: 'steps', url: null },
    { id: 'scotiabank', mode: 'steps', url: null },
  ]);
});

test('public payment URLs do not add an external payment picker when bank links are missing', () => {
  assert.deepEqual(paymentOptions({ payment_url: 'https://360pay.pe/p/synthetic_coupon' }), []);
  assert.equal(selectedPaymentOption([], 'bcp'), null);
});

test('unusable or credential-bearing payment links are never offered to the buyer', () => {
  for (const value of ['javascript:alert(1)', 'http://example.com/pay', 'https://user:secret@example.com/pay', 'not a link']) {
    assert.deepEqual(paymentOptions({ payment_url: value, bank_deeplinks: { yape: value, bcp: value, scotiabank: value } }), []);
  }
});

test('status refreshes preserve the selected bank and default safely if a bank becomes unavailable', () => {
  const banks = { yape: 'https://360pay.pe/l/synthetic_coupon/yape', bcp: 'https://360pay.pe/l/synthetic_coupon/bcp' };
  const options = paymentOptions({ bank_deeplinks: banks });
  assert.equal(selectedPaymentOption(options, null)?.id, 'yape');
  assert.equal(selectedPaymentOption(paymentOptions({ bank_deeplinks: { bcp: banks.bcp, yape: banks.yape } }), 'bcp')?.id, 'bcp');
  assert.equal(selectedPaymentOption(paymentOptions({ bank_deeplinks: { bcp: null, yape: banks.yape } }), 'bcp')?.id, 'yape');
});

test('unknown provider properties are not advertised as supported banks', () => {
  assert.deepEqual(paymentOptions({ bank_deeplinks: { other: 'https://360pay.pe/l/synthetic_coupon/other' } }), []);
});
