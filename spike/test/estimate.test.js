'use strict';
const test = require('node:test');
const assert = require('node:assert');
const E = require('../lib/estimate');

const TOKEN = 'TokenMint1111111111111111111111111111111111';
const mkPool = (over) => ({ address: 'p' + Math.random(), dex: 'pumpswap', base: TOKEN, quote: E.SOL, base_token_price_usd: '1', quote_token_price_usd: '50',
  base_token_price_native_currency: '0.02', quote_token_price_native_currency: '1', reserve_in_usd: '200000', ...over });

test('constant product: matches closed form', () => {
  const pools = [mkPool({})]; // reserve 200k -> depth 100k per side
  const est = E.estimateSale(TOKEN, pools, 10000, { refPrice: 1, fee: { cp: 0.0025 }, hopCost: 0 });
  const s = 10000 * (1 - 0.0025);
  const exact = (100000 * s) / (100000 + s);
  assert.ok(Math.abs(est.outUsd - exact) / exact < 1e-3, `${est.outUsd} vs ${exact}`);
});

test('split across two equal pools gives less impact than one pool', () => {
  const one = E.estimateSale(TOKEN, [mkPool({})], 20000, { refPrice: 1, hopCost: 0 });
  const two = E.estimateSale(TOKEN, [mkPool({}), mkPool({})], 20000, { refPrice: 1, hopCost: 0 });
  assert.ok(two.outUsd > one.outUsd);
});

test('pump.fun curve: depth from price and launch constants', () => {
  // at launch price 30 SOL / 1.073e9 tokens the virtual SOL reserve is exactly 30 SOL
  const p = mkPool({ dex: 'pump-fun', base_token_price_native_currency: String(30 / 1.073e9), quote_token_price_usd: '100' });
  const up = E.usablePools(TOKEN, [p])[0];
  const d = E.poolDepth(up, {});
  assert.ok(Math.abs(d.depth - 3000) < 1, String(d.depth)); // 30 SOL x $100
});

test('pools paired with unknown tokens are ignored', () => {
  const junk = mkPool({ quote: 'SomeOtherToken111111111111111111111111111111' });
  assert.strictEqual(E.usablePools(TOKEN, [junk]).length, 0);
});

test('fee fit: reads about 2 x fee from alternating small buys and sells', () => {
  const trades = [];
  for (let i = 0; i < 40; i++) {
    const buy = i % 2 === 0;
    trades.push({ to_token_address: buy ? TOKEN : E.SOL, from_token_address: buy ? E.SOL : TOKEN, price_to_in_usd: '1.01', price_from_in_usd: '0.99', volume_in_usd: '10', is_anomalous: false });
  }
  const r = E.fitFee(trades, TOKEN, 1e6);
  assert.ok(r && Math.abs(r.fee - 0.0101) < 0.001, JSON.stringify(r));
});
