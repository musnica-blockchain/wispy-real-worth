'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../lib/estimate');
const { analyse, cleanPools, errorPct } = require('../lib/exit');

const TOKEN = 'TokenMint1111111111111111111111111111111111';
let n = 0;
const pool = (over = {}) => ({ address: 'pool' + (++n), dex: 'pumpswap', base: TOKEN, quote: E.SOL, base_token_price_usd: '1', quote_token_price_usd: '50',
  base_token_price_native_currency: '0.02', quote_token_price_native_currency: '1', reserve_in_usd: '200000', volume_usd: { h24: '100000' }, ...over });

test('shown = amount x price, real is below it and above zero for a normal sale', () => {
  const a = analyse({ addr: TOKEN, amount: 10000, price: 1, pools: [pool()], trades: {} });
  assert.equal(a.ok, true);
  assert.equal(a.shown, 10000);
  assert.ok(a.real < a.shown && a.real > 0.8 * a.shown, String(a.real));
  assert.ok(Math.abs(a.haircutPct - 100 * (1 - a.real / a.shown)) < 1e-9);
});

test('constant product: closed form after fee and the SOL hop', () => {
  const a = analyse({ addr: TOKEN, amount: 10000, price: 1, pools: [pool()], trades: {} });
  const s = 10000 * (1 - 0.0025);
  const exact = ((100000 * s) / (100000 + s)) * (1 - 0.0003);
  assert.ok(Math.abs(a.real - exact) / exact < 2e-3, `${a.real} vs ${exact}`);
});

test('fees + impact add up to the haircut, and a tiny sale is almost all fees', () => {
  const big = analyse({ addr: TOKEN, amount: 50000, price: 1, pools: [pool()], trades: {} });
  assert.ok(Math.abs(big.feesPct + big.impactPct - big.haircutPct) < 1e-6);
  assert.ok(big.impactPct > 5);
  const tiny = analyse({ addr: TOKEN, amount: 10, price: 1, pools: [pool()], trades: {} });
  assert.ok(tiny.impactPct < 0.05 && tiny.feesPct > 0.2, JSON.stringify([tiny.feesPct, tiny.impactPct]));
});

test('bigger position loses a larger share (monotonic)', () => {
  const p = [pool()];
  const h = [1000, 10000, 40000].map((x) => analyse({ addr: TOKEN, amount: x, price: 1, pools: p, trades: {} }).haircutPct);
  assert.ok(h[0] < h[1] && h[1] < h[2], h.join(','));
});

test('days to exit: position / (share of daily volume), rounded up', () => {
  const a = analyse({ addr: TOKEN, amount: 50000, price: 1, pools: [pool({ volume_usd: { h24: '100000' } })], trades: {} });
  assert.equal(a.plan[10].days, 5); // $50k position, 10% of $100k a day = $10k a day
  assert.equal(a.plan[20].days, 3);
  assert.equal(a.plan[5].days, 10);
  assert.ok(Math.abs(a.plan[10].perDayUsd - 10000) < 1e-6);
});

test('a small position leaves in a day, and chunking is never reported as a loss', () => {
  const a = analyse({ addr: TOKEN, amount: 5000, price: 1, pools: [pool()], trades: {} });
  assert.equal(a.plan[10].days, 1);
  assert.equal(a.plan[10].savedUsd, 0);
  const b = analyse({ addr: TOKEN, amount: 60000, price: 1, pools: [pool()], trades: {} });
  assert.ok(b.plan[10].days > 1 && b.plan[10].savedUsd > 0, JSON.stringify(b.plan[10]));
  assert.ok(b.plan[10].chunkedRealUsd > b.real);
  assert.ok(b.plan[10].chunkedRealUsd <= b.shown);
});

test('no volume: no days, and a flag', () => {
  const a = analyse({ addr: TOKEN, amount: 1000, price: 1, pools: [pool({ volume_usd: { h24: '0' } })], trades: {} });
  assert.equal(a.plan[10], null);
  assert.ok(a.flags.some((f) => f.id === 'novolume'));
});

test('flags are facts about size and volume', () => {
  const a = analyse({ addr: TOKEN, amount: 60000, price: 1, pools: [pool({ volume_usd: { h24: '20000' } })], trades: {} });
  const ids = a.flags.map((f) => f.id);
  assert.ok(ids.includes('size') && ids.includes('volume') && ids.includes('onepool'), ids.join());
  assert.ok(a.flags.find((f) => f.id === 'size').text.includes('30%'));
});

test('junk guard: a look-alike pool with a fake price and huge reserve is ignored', () => {
  const real = pool({ reserve_in_usd: '50000' });
  const fake = pool({ base_token_price_usd: '9', reserve_in_usd: '1800000000' });
  assert.equal(cleanPools(TOKEN, [real, fake], 1).length, 1);
  const a = analyse({ addr: TOKEN, amount: 20000, price: 1, pools: [real, fake], trades: {} });
  const only = analyse({ addr: TOKEN, amount: 20000, price: 1, pools: [real], trades: {} });
  assert.equal(a.real, only.real);
});

test('pools paired with unknown tokens give "not ok", never a made-up number', () => {
  const a = analyse({ addr: TOKEN, amount: 100, price: 1, pools: [pool({ quote: 'Other1111111111111111111111111111111111111' })], trades: {} });
  assert.equal(a.ok, false);
  assert.match(a.reason, /no pool/);
});

test('real worth never exceeds shown', () => {
  const a = analyse({ addr: TOKEN, amount: 1, price: 1, pools: [pool({ reserve_in_usd: '1e12' })], trades: {} });
  assert.ok(a.real <= a.shown);
});

test('errorPct: signed miss against the live quote', () => {
  assert.equal(errorPct(95, 100), -5);
  assert.equal(errorPct(110, 100), 10);
  assert.equal(errorPct(1, 0), null);
});

test('a position far bigger than the pools: days are given, but no "same pools every day" simulation past 90 days', () => {
  const a = analyse({ addr: TOKEN, amount: 5e7, price: 1, pools: [pool({ reserve_in_usd: '2000', volume_usd: { h24: '500' } })], trades: {} });
  assert.ok(a.plan[10].days > 90);
  assert.equal(a.plan[10].chunkedRealUsd, null); assert.equal(a.plan[10].savedUsd, null);
  assert.ok(a.flags.find((f) => f.id === 'size').text.includes('more than 10 times'));
  assert.ok(a.real < 0.01 * a.shown);
});
