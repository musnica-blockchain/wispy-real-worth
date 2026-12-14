'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyse } = require('../lib/exit');
const { fillImages } = require('../lib/logos');
const { makeHistory } = require('../lib/history');

const E = require('../lib/estimate');
const TOKEN = 'TokenMint1111111111111111111111111111111111';
let n = 0;
const pool = (over = {}) => ({ address: 'pool' + (++n), dex: 'pumpswap', base: TOKEN, quote: E.SOL, base_token_price_usd: '1', quote_token_price_usd: '50',
  base_token_price_native_currency: '0.02', quote_token_price_native_currency: '1', reserve_in_usd: '200000', volume_usd: { h24: '100000' }, ...over });

test('plan has the seven rates and bigger bags lose more at faster rates', () => {
  const a = analyse({ addr: TOKEN, amount: 60000, price: 1, pools: [pool()], trades: {}, fees: null });
  assert.equal(a.ok, true);
  assert.deepEqual(Object.keys(a.plan).sort((x, y) => x - y), ['0.5', '1', '1.5', '2', '3', '4', '5', '7', '10', '14', '20', '28', '35', '50', '75', '100']);
  const p = a.plan;
  assert.ok(p[5].chunkedRealUsd > p[50].chunkedRealUsd + 100, p[5].chunkedRealUsd + ' vs ' + p[50].chunkedRealUsd); // slower = less impact
  assert.ok(p[1].chunkedRealUsd > p[5].chunkedRealUsd && p[1].days > p[50].days);
  { assert.ok(Math.abs(p[5].lossUsd - (a.shown - p[5].chunkedRealUsd)) < 1e-6); assert.ok(p[5].lossPct >= 0); }
  assert.ok(a.why && ['all', 'part', 'none'].includes(a.why.canSell) && a.why.reasons.length >= 1);
  for (const r of a.why.reasons) assert.ok(r.text.split(' ').length <= 8);
});

test('why: no volume and no pool reasons come from real fields', () => {
  const a = analyse({ addr: TOKEN, amount: 5e7, price: 1, pools: [pool({ reserve_in_usd: '2000', volume_usd: { h24: '0' } })], trades: {} });
  assert.ok(a.why.reasons.some((r) => r.code === 'low-volume'));
  assert.ok(a.why.reasons.some((r) => r.code === 'big-impact' || r.code === 'thin-liquidity'));
  assert.equal(a.plan[1], null);
  const none = analyse({ addr: TOKEN, amount: 1, price: 1, pools: [], trades: {} });
  assert.equal(none.ok, false); assert.equal(none.why.canSell, 'none'); assert.equal(none.why.reasons[0].code, 'no-pools');
});

test('fillImages: one batched call, coin image wins, failure keeps the old image', async () => {
  let calls = 0; let url = '';
  const v3 = { enabled: true, get: async (p) => { calls++; url = p; return [{ id: 'a', image: 'https://coin-images.coingecko.com/a.png' }]; } };
  const rows = [{ image: 'https://x/old.png', id: 'a' }, { image: null, id: 'b' }, { id: 'c' }];
  await fillImages(v3, rows, (r) => r.id);
  assert.equal(calls, 1); assert.ok(url.includes('ids=a,b,c') || url.includes('ids=a%2Cb') || url.includes('ids=a'));
  assert.equal(rows[0].image, 'https://coin-images.coingecko.com/a.png'); assert.equal(rows[1].image, null); assert.equal(rows[2].image, null);
  const bad = [{ image: 'https://x/old.png', id: 'a' }];
  await fillImages({ enabled: true, get: async () => { throw new Error('boom'); } }, bad, (r) => r.id);
  assert.equal(bad[0].image, 'https://x/old.png');
});

test('history: coin ids via market_chart, caches, thins to points, bad input refused', async () => {
  let calls = 0; const urls = [];
  const prices = Array.from({ length: 200 }, (_, i) => [1700000000000 + i * 3600000, 100 + i]);
  const v3 = { enabled: true, get: async (p) => { calls++; urls.push(p); return { prices, total_volumes: prices.map((x) => [x[0], 5]) }; } };
  const { history } = makeHistory({ gt: null, v3 });
  const r = await history('manual', 'bitcoin', '1w', 60);
  assert.equal(r.ok, true); assert.equal(r.source, 'coingecko'); assert.ok(r.points.length <= 60 && r.points[0].t < r.points[1].t && r.points[0].v === 5);
  assert.ok(urls[0].includes('days=7'));
  await history('manual', 'bitcoin', '1w', 60); assert.equal(calls, 1);
  await history('manual', 'bitcoin', 'max', 60); assert.ok(urls[1].includes('days=max'));
  await history('manual', 'bitcoin', '1y', 60); assert.ok(urls[2].includes('days=365'));
  assert.equal((await history('manual', 'bitcoin', '9x')).ok, false);
  assert.equal((await history('manual', '../x', '1d')).ok, false);
});

test('history: onchain tokens use the deepest pool ohlcv', async () => {
  const gt = { get: async (p) => (p.includes('/pools?page') ? { data: [{ attributes: { address: 'POOL1' } }] } : { data: { attributes: { ohlcv_list: [[1700000100, 1, 2, 0.5, 1.5, 10], [1700000000, 1, 2, 0.5, 1.2, 7]] } } }) };
  const { history } = makeHistory({ gt, v3: null });
  const r = await history('eth', '0xabc', '1d', 10);
  assert.equal(r.ok, true); assert.equal(r.source, 'geckoterminal'); assert.deepEqual(r.points.map((p) => p.c), [1.2, 1.5]);
});

test('history: asks for the price of the side our token is on (quote token of the pool gets token=quote)', async () => {
  const urls = [];
  const gt = { get: async (p) => { urls.push(p); return p.includes('/pools?page') ? { data: [{ attributes: { address: 'POOL1' }, relationships: { base_token: { data: { id: 'eth_0xweth' } }, quote_token: { data: { id: 'eth_0xabc' } } } }] } : { data: { attributes: { ohlcv_list: [[1700000000, 1, 1, 1, 1, 1], [1700000100, 1, 1, 1, 1, 1]] } } }; } };
  const { history } = makeHistory({ gt, v3: null });
  assert.equal((await history('eth', '0xabc', '1w', 10)).ok, true);
  assert.ok(urls[1].includes('token=quote') && urls[1].includes('currency=usd'), urls[1]);
  const { history: h2 } = makeHistory({ gt: { get: async (p) => { urls.push(p); return p.includes('/pools?page') ? { data: [{ attributes: { address: 'P2' }, relationships: { base_token: { data: { id: 'eth_0xabc' } }, quote_token: { data: { id: 'eth_0xweth' } } } }] } : { data: { attributes: { ohlcv_list: [[1, 1, 1, 1, 1, 1], [2, 1, 1, 1, 1, 1]] } } }; } }, v3: null });
  await h2('eth', '0xabc', '1w', 10);
  assert.ok(urls[urls.length - 1].includes('token=base'));
});
