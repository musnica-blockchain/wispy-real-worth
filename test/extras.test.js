'use strict';
// The review follow-ups: 7-day volume for the exit plan, SOL fee, USDC peg, SOL kept back, wallet PnL (mocked: no key yet), samples.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../lib/estimate');
const { analyse, volume7 } = require('../lib/exit');
const { dailyVolumes, ohlcvPools } = require('../lib/collect');
const { walletPnl, pnlAllowed } = require('../lib/pnl');
const { SAMPLES, isSample } = require('../lib/samples');
const { makeHandlers } = require('../lib/handlers');
const { snap, fakeGecko, fakeJup } = require('./helpers');

const TOKEN = 'TokenMint1111111111111111111111111111111111';
let n = 0;
const pool = (over = {}) => ({ address: 'p' + (++n), dex: 'pumpswap', base: TOKEN, quote: E.SOL, base_token_price_usd: '1', quote_token_price_usd: '50',
  base_token_price_native_currency: '0.02', quote_token_price_native_currency: '1', reserve_in_usd: '400000', volume_usd: { h24: '100000' }, ...over });

test('dailyVolumes drops the unfinished current day and keeps the 7 newest full days', () => {
  const now = Date.parse('2026-12-11T15:00:00Z'); const day = 86400; const t0 = Math.floor(now / 86400000) * 86400;
  const list = [[t0, 1, 1, 1, 1, 999], ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => [t0 - i * day, 1, 1, 1, 1, i * 10])];
  const v = dailyVolumes({ data: { attributes: { ohlcv_list: list } } }, now);
  assert.deepEqual(v, [10, 20, 30, 40, 50, 60, 70]);
  assert.equal(dailyVolumes({ __notFound: true }, now), null);
});

test('ohlcvPools: biggest pools by 24 h volume against SOL or a stablecoin, stops once 85% is covered', () => {
  const ps = [pool({ volume_usd: { h24: '900' } }), pool({ volume_usd: { h24: '80' } }), pool({ volume_usd: { h24: '20' } }), pool({ quote: 'Unknown1111', volume_usd: { h24: '5000' } })];
  assert.equal(ohlcvPools(ps, 3).length, 1);
  assert.equal(ohlcvPools(ps.slice(0, 3).map((p) => ({ ...p, volume_usd: { h24: '100' } })), 2).length, 2);
});

test('exit plan rests on the 7-day average when there is history, and says so', () => {
  const p = pool();
  const flat = analyse({ addr: TOKEN, amount: 200000, price: 1, pools: [p], trades: {} });
  const hist = analyse({ addr: TOKEN, amount: 200000, price: 1, pools: [p], trades: {}, ohlcv: { [p.address]: [50000, 50000, 50000, 50000, 50000, 50000, 50000] } });
  assert.equal(flat.volume7, null);
  assert.equal(hist.volume7, 50000); assert.equal(hist.volume7Days, 7);
  assert.equal(hist.plan[10].days, 40); assert.equal(flat.plan[10].days, 20); // 200k at 10% of 50k vs 10% of 100k
  assert.ok(!hist.flags.some((f) => f.id === 'spike'), 'today is 2x the average: below the 3x line');
  const spiky = analyse({ addr: TOKEN, amount: 200000, price: 1, pools: [p], trades: {}, ohlcv: { [p.address]: [20000, 20000, 20000, 20000, 20000, 20000, 20000] } });
  assert.ok(spiky.flags.some((f) => f.id === 'spike'));
});

test('volume7: pools not read are covered by scaling with their share of the 24 h volume; too little history gives null', () => {
  const a = pool({ volume_usd: { h24: '60000' } }); const b = pool({ volume_usd: { h24: '40000' } });
  const ups = E.usablePools(TOKEN, [a, b]);
  const v = volume7(ups, { [a.address]: [30000, 30000, 30000] }, 100000);
  assert.ok(Math.abs(v.usd - 50000) < 1e-6 && Math.abs(v.coverage - 0.6) < 1e-9);
  assert.equal(volume7(ups, { [a.address]: [30000, 30000] }, 100000), null);
  assert.equal(volume7(ups, null, 100000), null);
});

test('SOL: concentrated SOL/USDC pools use a 0.04% fee, not the 0.25% generic default', () => {
  const s = snap('run1', 'SOL');
  const q = s.quotes.find((x) => x.out != null);
  const a = analyse({ addr: s.addr, amount: q.amountTokens, price: +s.token.price_usd, pools: s.pools, trades: {} });
  assert.ok(a.feesPct < 0.2, 'fees ' + a.feesPct);
});

const SOLANA = snap('run1', 'SOL');
const rpcOf = (tokens, extra = {}) => ({ balances: async () => ({ accounts: tokens.length, tokens, ...extra }) });
const USDC = [...E.STABLES][0];
test('wallet: USDC counts at $1.00 while it holds its peg, and the SOL kept back is reported', async () => {
  const gt = fakeGecko([SOLANA]); const g0 = gt.get;
  gt.get = async (p) => { const r = await g0(p); if (p.includes('/multi/')) r.data.push({ attributes: { address: USDC, symbol: 'USDC', name: 'USD Coin', decimals: 6, price_usd: '0.9975', total_reserve_in_usd: '1', volume_usd: { h24: '0' } } }); return r; };
  const h = makeHandlers({ gt, jup: fakeJup([SOLANA]), rpc: rpcOf([{ mint: USDC, raw: '1000000000', decimals: 6 }], { reservedLamports: '10000000' }) });
  const r = await h.wallet('GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ');
  const cash = r.body.holdings.find((x) => x.mint === USDC);
  assert.equal(cash.price, 1); assert.equal(cash.shown, 1000);
  assert.equal(r.body.counts.reservedSol, 0.01);
  const t = await h.token(USDC, '1000000000', 6);
  assert.equal(t.body.real, 1000);
});

test('wallet PnL: only with a paid key, only for sample wallets unless PNL_WALLETS=all, never breaks the wallet look-up', async () => {
  const sample = SAMPLES[0].address; const other = 'Zz'.repeat(16);
  assert.ok(isSample(sample)); assert.equal(pnlAllowed(sample, {}), true); assert.equal(pnlAllowed('Zz'.repeat(16), {}), false);
  assert.equal(pnlAllowed('Zz'.repeat(16), { PNL_WALLETS: 'all' }), true); assert.equal(pnlAllowed(sample, { PNL_WALLETS: 'off' }), false);
  const body = { data: { attributes: { token_stats: [{ network: 'solana', address: 'MintA', average_buy_price_usd: '2.5', total_buy_usd: '500', total_sell_usd: '100', total_buy_count: 4, total_sell_count: 1, realized_pnl_usd: '10', unrealized_pnl_usd: '5' }, { network: 'eth', address: '0xabc' }] } } };
  const calls = [];
  const gt = { hasKey: true, isPublic: false, get: async (p) => { calls.push(p); return body; } };
  const m = await walletPnl(gt, sample, {});
  assert.equal(m.get('MintA').avgBuyUsd, 2.5); assert.equal(m.get('MintA').buys, 4); assert.ok(!m.has('0xabc'));
  assert.match(calls[0], /^\/wallets\/.+\/pnl\?networks=solana/);
  assert.equal(await walletPnl(gt, other, {}), null, 'not a sample wallet');
  assert.equal(await walletPnl({ ...gt, hasKey: false }, sample, {}), null, 'no key');
  assert.equal(await walletPnl({ ...gt, isPublic: true }, sample, {}), null, 'public tier');
  assert.equal(await walletPnl({ ...gt, get: async () => { throw new Error('403'); } }, sample, {}), null, 'plan without PnL');
  // end to end: the cost basis lands on the holding
  const g2 = fakeGecko([SOLANA]);
  const gtk = { hasKey: true, isPublic: false, get: (p) => (p.startsWith('/wallets/') ? Promise.resolve({ data: { attributes: { token_stats: [{ network: 'solana', address: SOLANA.addr, average_buy_price_usd: '40', total_buy_usd: '400' }] } } }) : g2.get(p)) };
  const h = makeHandlers({ gt: gtk, jup: fakeJup([SOLANA]), rpc: rpcOf([{ mint: SOLANA.addr, raw: '2000000000', decimals: 9 }]) });
  const r = await h.wallet(sample);
  assert.equal(r.body.counts.pnl, true);
  assert.equal(r.body.holdings[0].pnl.costUsd, 80);
});

test('a position bigger than all the pool money is flagged as a ceiling; a small one is not', () => {
  const p = pool({ reserve_in_usd: '100000' });
  const big = analyse({ addr: TOKEN, amount: 500000, price: 1, pools: [p], trades: {} });
  const small = analyse({ addr: TOKEN, amount: 5000, price: 1, pools: [p], trades: {} });
  assert.ok(big.flags.some((f) => f.id === 'ceiling')); assert.ok(!small.flags.some((f) => f.id === 'ceiling'));
});
