'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { estimateFromVolume, sigmaFrom } = require('../lib/volume');
const { makeHandlers } = require('../lib/handlers');

test('volume estimate: always numbers, bigger bags lose more, slower plans lose less', () => {
  const a = estimateFromVolume({ amount: 1000000, price: 0.01, volume24: 20000, sigma: 0.15, fees: { perTxUsd: 0.05, approvalUsd: 0 } });
  assert.equal(a.ok, true);
  assert.equal(a.estimated, true);
  assert.ok(a.real > 0 && a.real < a.shown);
  assert.ok(a.haircutPct > 0 && a.haircutPct < 100);
  assert.ok(a.plan['10'].chunkedRealUsd > a.real);
  assert.ok(a.plan['1'].chunkedRealUsd > a.plan['10'].chunkedRealUsd);
  assert.ok(a.plan['1'].days > a.plan['10'].days);
  assert.ok(a.why.reasons.some((r) => r.code === 'volume-estimate'));
  const small = estimateFromVolume({ amount: 1000, price: 0.01, volume24: 20000, sigma: 0.15 });
  assert.ok(small.haircutPct < a.haircutPct);
});

test('volume estimate: a thin pool caps how much can be sold even when volume is high', () => {
  const free = estimateFromVolume({ amount: 100000, price: 1, volume24: 1e6, sigma: 0.05 });
  const thin = estimateFromVolume({ amount: 100000, price: 1, volume24: 1e6, sigma: 0.05, reserve: 40000 });
  assert.ok(thin.haircutPct > free.haircutPct + 30);
  assert.equal(thin.liquidity, 40000);
});

test('volume estimate: no trades in 24 h means nothing can be sold, said plainly', () => {
  const a = estimateFromVolume({ amount: 5000, price: 1, volume24: 0, sigma: null });
  assert.equal(a.ok, true);
  assert.equal(a.real, 0);
  assert.equal(a.why.canSell, 'none');
  assert.equal(a.why.reasons[0].code, 'low-volume');
});

test('volume estimate: plans reach ten years, longer is null', () => {
  const a = estimateFromVolume({ amount: 1e6, price: 1, volume24: 1000, sigma: 0.2 });
  assert.equal(a.plan['100'].days, 1000);
  assert.equal(a.plan['0.1'], null);
  assert.equal(a.plan['1'], null);
});

test('sigma from hourly closes', () => {
  const flat = Array.from({ length: 48 }, () => ({ c: 1 }));
  assert.equal(sigmaFrom(flat), null);
  const wavy = Array.from({ length: 48 }, (_, i) => ({ c: 1 + (i % 2 ? 0.02 : 0) }));
  const s = sigmaFrom(wavy);
  assert.ok(s > 0.02 && s <= 1);
  assert.equal(sigmaFrom([{ c: 1 }]), null);
});
