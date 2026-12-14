'use strict';
// Exchange order books (lib/cex.js), network fees (lib/fees.js) and how exit.js / handlers.js use them. All fetches are mocked.
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCex, pickVenues, cexSell, summarise, coinIdFor, TAKER_FEE } = require('../lib/cex');
const { makeFees, SOL_BASE_LAMPORTS, SOL_PRIORITY_LAMPORTS, GAS_SWAP, GAS_APPROVAL, GAS_TRANSFER_ERC20, GAS_TRANSFER_NATIVE, FALLBACK_GWEI } = require('../lib/fees');
const { analyse } = require('../lib/exit');
const E = require('../lib/estimate');
const { makeClient } = require('../lib/gecko');
const { makeHandlers } = require('../lib/handlers');
const { WRAPPED_NATIVE } = require('../lib/networks');
const { SOL_MINT } = require('../lib/solana');

const tk = (name, over = {}) => ({ coin_id: 'coinx', base: 'X', target: 'USDT', market: { name, identifier: name.toLowerCase() }, bid_ask_spread_percentage: 0.1, cost_to_move_down_usd: 100000,
  converted_last: { usd: 10 }, converted_volume: { usd: 1000000 }, trust_score: 'green', is_stale: false, is_anomaly: false, ...over });

test('pickVenues keeps good pairs and refuses stale, anomalous, yellow, non-USD, bad-price and no-spread pairs', () => {
  const list = [
    tk('Good'), tk('Green', { trust_score: 'green' }), tk('Unrated', { trust_score: null }), tk('Binance', { trust_score: null }), tk('Stale', { is_stale: true }), tk('Anom', { is_anomaly: true }), tk('Yellow', { trust_score: 'yellow' }),
    tk('Thb', { target: 'THB' }), tk('Off', { converted_last: { usd: 11 } }), tk('NoSpread', { bid_ask_spread_percentage: null }), tk('NoDepth', { cost_to_move_down_usd: null }),
    tk('Other', { coin_id: 'another' }), tk('Usdc', { target: 'USDC' }),
  ];
  const v = pickVenues(list, { refPrice: 10, coinId: 'coinx' });
  assert.deepEqual(v.map((x) => x.name).sort(), ['Binance', 'Good', 'Green', 'Usdc']);
  assert.deepEqual(pickVenues(list, { refPrice: 50, coinId: 'coinx' }), []); // all far from the on-chain price
  assert.deepEqual(pickVenues(null), []);
});

test('a venue depth never counts for more than its own volume or 3x the median depth', () => {
  const v = pickVenues([tk('A', { cost_to_move_down_usd: 50000 }), tk('B', { cost_to_move_down_usd: 60000 }), tk('C', { cost_to_move_down_usd: 40000 }),
    tk('Padded', { cost_to_move_down_usd: 9e6, converted_volume: { usd: 5e7 } }), tk('Thin', { cost_to_move_down_usd: 80000, converted_volume: { usd: 20000 } })]);
  const by = Object.fromEntries(v.map((x) => [x.name, x.depthUsd]));
  assert.equal(by.Thin, 20000);
  assert.equal(by.Padded, 150000); // 3 x median(50k, 60k, 40k, 9M->..., 20k)
  assert.equal(by.A, 50000);
});

test('cexSell: one venue follows the closed form and never goes past its depth', () => {
  const [v] = pickVenues([tk('Only', { bid_ask_spread_percentage: 0.2, cost_to_move_down_usd: 100000 })]);
  const c0 = 0.002 / 2 + TAKER_FEE;
  const r = cexSell([v], 50000);
  const exact = 50000 * (1 - c0) - 0.01 * 50000 ** 2 / 100000;
  assert.ok(Math.abs(r.outUsd - exact) / exact < 1e-9, r.outUsd + ' vs ' + exact);
  assert.equal(r.unfilledUsd, 0);
  const big = cexSell([v], 400000);
  assert.ok(Math.abs(big.soldUsd - 100000) < 1e-6);
  assert.ok(Math.abs(big.unfilledUsd - 300000) < 1e-6);
  assert.ok(big.outUsd < 100000); // extra size is not sold at the depth price
  assert.deepEqual(cexSell([], 10).byVenue, []);
});

test('cexSell fills the cheaper venue first and equalises the marginal cost', () => {
  const v = pickVenues([tk('Cheap', { bid_ask_spread_percentage: 0.02, cost_to_move_down_usd: 100000 }), tk('Dear', { bid_ask_spread_percentage: 1, cost_to_move_down_usd: 100000 })]);
  const small = cexSell(v, 1000);
  assert.deepEqual(small.byVenue.map((b) => b.name), ['Cheap']);
  const big = cexSell(v, 150000);
  assert.equal(big.byVenue.length, 2);
  assert.ok(big.byVenue.find((b) => b.name === 'Cheap').soldUsd > big.byVenue.find((b) => b.name === 'Dear').soldUsd);
  const s = summarise(v, big.byVenue);
  assert.equal(s.exchanges.length, 2);
  assert.ok(Math.abs(s.exchanges.reduce((a, e) => a + e.soldUsd, 0) - 150000) < 1e-6);
});

test('coinIdFor: wrapped natives trade under the native coin id, tokens keep their own id', () => {
  assert.equal(coinIdFor('solana', SOL_MINT, 'wrapped-solana'), 'solana');
  assert.equal(coinIdFor('eth', WRAPPED_NATIVE.eth, 'weth'), 'ethereum');
  assert.equal(coinIdFor('bsc', WRAPPED_NATIVE.bsc, 'wbnb'), 'binancecoin');
  assert.equal(coinIdFor('eth', '0xc18360217d8f7ab5e7c516566761ea12ce7f9d72', 'ethereum-name-service'), 'ethereum-name-service');
  assert.equal(coinIdFor('eth', '0xc18360217d8f7ab5e7c516566761ea12ce7f9d72', null), null);
});

test('makeCex: off without the pro key, sends the key header to the pro host, caches, 404 is "no listing"', async () => {
  const calls = [];
  const fetch = async (url, o) => { calls.push([url, o.headers]); return url.includes('/nolist/') ? { status: 404, ok: false } : { status: 200, ok: true, json: async () => ({ tickers: [tk('Good')] }) }; };
  const off = makeCex({ env: {}, fetch });
  assert.equal(off.enabled, false); assert.equal(await off.tickers('coinx'), null);
  assert.equal(makeCex({ env: { COINGECKO_API_KEY: 'k' }, gt: { base: 'https://api.geckoterminal.com/api/v2', isPublic: true }, fetch }).enabled, false);
  let t = 1000;
  const c = makeCex({ env: { COINGECKO_API_KEY: 'k' }, fetch, now: () => t });
  assert.equal(c.enabled, true);
  const v1 = await c.venues('coinx', 10); await c.venues('coinx', 10);
  assert.equal(v1.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://pro-api.coingecko.com/api/v3/coins/coinx/tickers?depth=true&order=volume_desc');
  assert.equal(calls[0][1]['x-cg-pro-api-key'], 'k');
  t += 61000; await c.venues('coinx', 10); assert.equal(calls.length, 2);
  assert.deepEqual(await c.venues('nolist', 10), []);
  assert.equal(await c.tickers('bad id!'), null);
});

// ---------- network fees ----------
const rpcFetch = (gweiHex, urls = []) => async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ result: gweiHex }) }; };
const gtPrice = (px, calls = []) => ({ get: async (p) => { calls.push(p); return px == null ? { __notFound: true } : { data: { attributes: { price_usd: String(px) } } }; } });

test('fees: Solana = (5000 + priority) lamports x SOL price', async () => {
  const f = makeFees({ gt: gtPrice(60) });
  const q = await f.quote('solana');
  const expect = ((SOL_BASE_LAMPORTS + SOL_PRIORITY_LAMPORTS) / 1e9) * 60;
  assert.ok(Math.abs(q.perTxUsd - expect) < 1e-12);
  assert.equal(q.approvalUsd, 0);
  assert.ok(q.perTxUsd < 0.01);
});

test('fees: EVM = live gas price x 180,000 gas x native price, approval and transfer on top, cached 60 s', async () => {
  const urls = []; const prices = [];
  let t = 0;
  const f = makeFees({ gt: gtPrice(2000, prices), fetch: rpcFetch('0x' + (15e9).toString(16), urls), now: () => t });
  const q = await f.quote('eth');
  assert.ok(Math.abs(q.perTxUsd - GAS_SWAP * 15e-9 * 2000) < 1e-9);
  assert.ok(Math.abs(q.perTxUsd - 5.4) < 1e-9);
  assert.ok(Math.abs(q.approvalUsd - GAS_APPROVAL * 15e-9 * 2000) < 1e-9);
  assert.ok(Math.abs(q.transferUsd - GAS_TRANSFER_ERC20 * 15e-9 * 2000) < 1e-9);
  assert.equal(q.gasGwei, 15); assert.equal(q.source, 'rpc');
  assert.equal(urls[0], 'https://ethereum-rpc.publicnode.com');
  const n = await f.quote('eth', { native: true });
  assert.equal(n.approvalUsd, 0);
  assert.ok(Math.abs(n.transferUsd - GAS_TRANSFER_NATIVE * 15e-9 * 2000) < 1e-9);
  assert.equal(urls.length, 1); assert.equal(prices.length, 1); // cached
  t = 61000; await f.quote('eth'); assert.equal(urls.length, 2);
  assert.equal(prices[0], '/networks/eth/tokens/' + WRAPPED_NATIVE.eth);
});

test('fees: unknown RPC or a broken answer uses the named constant; no native price means null, never a made-up fee', async () => {
  const f = makeFees({ gt: gtPrice(2000), fetch: async () => { throw new Error('down'); } });
  const q = await f.quote('eth');
  assert.equal(q.source, 'fallback'); assert.equal(q.gasGwei, FALLBACK_GWEI);
  const z = await makeFees({ gt: gtPrice(2000), fetch: rpcFetch('0x0') }).quote('base');
  assert.equal(z.source, 'fallback');
  const other = await makeFees({ gt: gtPrice(2000), fetch: rpcFetch('0x1') }).quote('zksync');
  assert.equal(other.source, 'fallback');
  assert.equal(await makeFees({ gt: gtPrice(null) }).quote('eth'), null);
  assert.equal(await makeFees({ gt: gtPrice(2000) }).quote('monad'), null); // no wrapped native listed
  assert.equal(await makeFees({ gt: { get: async () => { throw new Error('x'); } } }).quote('solana'), null);
});

// ---------- analyse with exchanges and network fees ----------
const TOKEN = 'TokenMint1111111111111111111111111111111111';
let n = 0;
const pool = (over = {}) => ({ address: 'pool' + (++n), dex: 'pumpswap', base: TOKEN, quote: E.SOL, base_token_price_usd: '10', quote_token_price_usd: '50',
  base_token_price_native_currency: '0.2', quote_token_price_native_currency: '1', reserve_in_usd: '200000', volume_usd: { h24: '100000' }, ...over });
const venues = (...list) => pickVenues(list.length ? list : [tk('Alpha'), tk('Beta', { cost_to_move_down_usd: 150000, converted_volume: { usd: 3e6 } })], { refPrice: 10 });

test('no exchange and no fee: the answer is the old on-chain one', () => {
  const a = analyse({ addr: TOKEN, amount: 1000, price: 10, pools: [pool()], trades: {} });
  assert.equal(a.venues.cexUsd, 0); assert.ok(Math.abs(a.venues.dexUsd - 10000) < 1e-6);
  assert.equal(a.cex, null); assert.equal(a.networkFee, null);
  assert.ok(Math.abs(a.real - a.onchainUsd) < 1e-9);
  assert.ok(!a.flags.some((f) => f.id === 'nofee' || f.id === 'cexdown'));
});

test('a big holder of a coin with deep exchange books loses far less than the pools alone say', () => {
  const pools = [pool()];
  const poolsOnly = analyse({ addr: TOKEN, amount: 40000, price: 10, pools, trades: {} }); // $400k into a $200k pool
  const both = analyse({ addr: TOKEN, amount: 40000, price: 10, pools, trades: {}, cexVenues: venues() });
  assert.ok(both.real > poolsOnly.real * 1.5, both.real + ' vs ' + poolsOnly.real);
  assert.ok(both.venues.cexUsd > 0 && both.venues.dexUsd > 0);
  assert.ok(Math.abs(both.venues.cexUsd + both.venues.dexUsd - both.shown) < 1e-6);
  assert.ok(both.cex.depthUsd > 0 && both.cex.exchanges.length === 2 && both.cex.exchanges.reduce((s, e) => s + e.soldUsd, 0) > 0);
  assert.ok(both.cex.exchanges.every((e) => e.soldUsd <= e.depthUsd + 1e-6));
  assert.ok(Math.abs(both.onchainUsd - poolsOnly.real) < 1e-6); // the proof still compares like with like
  assert.ok(Math.abs(both.feesPct + both.impactPct - both.haircutPct) < 1e-6);
});

test('the combined route is never worse than either venue alone and never beats a free market', () => {
  const pools = [pool()];
  for (const amount of [50, 500, 5000, 20000, 60000]) {
    const both = analyse({ addr: TOKEN, amount, price: 10, pools, trades: {}, cexVenues: venues() });
    const dex = analyse({ addr: TOKEN, amount, price: 10, pools, trades: {} });
    assert.ok(both.real >= dex.real - 1e-6, amount + ': ' + both.real + ' < ' + dex.real);
    assert.ok(both.real <= both.shown + 1e-9);
  }
});

test('nothing is extrapolated past the order-book depth: a coin with only exchange books flags what is left', () => {
  const v = venues(tk('Alpha', { cost_to_move_down_usd: 100000 }));
  const a = analyse({ addr: TOKEN, amount: 30000, price: 10, pools: [], trades: {}, cexVenues: v }); // $300k vs $100k depth
  assert.equal(a.ok, true);
  assert.ok(a.real < 100000);                              // at most the visible depth, minus costs
  assert.ok(a.real > 90000);
  assert.ok(a.flags.some((f) => f.id === 'beyond'));
  const mix = analyse({ addr: TOKEN, amount: 40000, price: 10, pools: [pool()], trades: {}, cexVenues: venues(tk('Alpha', { cost_to_move_down_usd: 100000 })) });
  assert.ok(mix.flags.some((f) => f.id === 'cexdepth')); // books used up, pools take the rest
  assert.ok(a.venues.cexUsd <= 100000 + 1e-6);
  assert.equal(analyse({ addr: TOKEN, amount: 3, price: 10, pools: [], trades: {} }).ok, false); // no pool, no exchange: still "not ok"
});

test('the exit plan counts exchange volume: more daily capacity, fewer days', () => {
  const pools = [pool()];
  const a = analyse({ addr: TOKEN, amount: 40000, price: 10, pools, trades: {} });
  const b = analyse({ addr: TOKEN, amount: 40000, price: 10, pools, trades: {}, cexVenues: venues() });
  assert.ok(b.plan[10].days < a.plan[10].days, b.plan[10].days + ' vs ' + a.plan[10].days);
  const vol = 100000 + 1000000 + 3e6;
  assert.equal(b.plan[10].days, Math.ceil(400000 / (0.1 * vol)));
});

const FEES = { perTxUsd: 5.4, approvalUsd: 1.5, transferUsd: 1.95, nativeUsd: 2000, gasGwei: 15, source: 'rpc' };
test('network fees: a $10 coin on a busy chain is eaten by gas; the fee is in real, haircut and feesPct', () => {
  const a = analyse({ addr: TOKEN, amount: 1, price: 10, pools: [pool()], trades: {}, fees: FEES, network: 'solana' });
  assert.ok(a.real < 5, String(a.real)); // 10 - 5.4 - 1.5 - 0.03
  assert.ok(a.haircutPct > 50);
  assert.ok(Math.abs(a.networkFee.nowUsd - 6.9) < 1e-9);
  assert.ok(Math.abs(a.feesPct + a.impactPct - a.haircutPct) < 1e-6);
  assert.ok(a.flags.some((f) => f.id === 'gas'));
  const tiny = analyse({ addr: TOKEN, amount: 0.1, price: 10, pools: [pool()], trades: {}, fees: FEES });
  assert.equal(tiny.real, 0); assert.equal(tiny.haircutPct, 100); // the fee is bigger than the coin: nothing is left, never negative
});

test('network fees: one swap now, one per chunk in the plan, the approval only once; moving to an exchange costs a transfer', () => {
  const pools = [pool()];
  const a = analyse({ addr: TOKEN, amount: 40000, price: 10, pools, trades: {}, fees: { ...FEES, perTxUsd: 5, approvalUsd: 2, transferUsd: 3 } });
  assert.ok(Math.abs(a.networkFee.nowUsd - 7) < 1e-9); // 1 swap + approval
  assert.equal(a.networkFee.chunkTxs[10], a.plan[10].days); // one swap per day
  const free = analyse({ addr: TOKEN, amount: 40000, price: 10, pools, trades: {} });
  const days = a.plan[10].days;
  // same market every day: paying one swap per day (+ approval once) costs exactly that much more than the free plan
  assert.ok(Math.abs((free.plan[10].chunkedRealUsd - a.plan[10].chunkedRealUsd) - (days * 5 + 2)) < 0.5, String(free.plan[10].chunkedRealUsd - a.plan[10].chunkedRealUsd));
  const both = analyse({ addr: TOKEN, amount: 40000, price: 10, pools, trades: {}, cexVenues: venues(), fees: { ...FEES, perTxUsd: 5, approvalUsd: 2, transferUsd: 3 } });
  assert.ok(both.venues.cexUsd > 0);
  assert.ok(Math.abs(both.networkFee.nowUsd - (both.venues.dexUsd > 0 ? 7 : 0) - 3) < 1e-9, String(both.networkFee.nowUsd));
});

test('network fees: asked but no data -> "No data" flag and no fee subtracted', () => {
  const a = analyse({ addr: TOKEN, amount: 1000, price: 10, pools: [pool()], trades: {}, fees: false });
  assert.equal(a.networkFee, null);
  assert.ok(a.flags.some((f) => f.id === 'nofee'));
  const b = analyse({ addr: TOKEN, amount: 1000, price: 10, pools: [pool()], trades: {}, cexDown: true });
  assert.ok(b.flags.some((f) => f.id === 'cexdown'));
});

// ---------- handlers ----------
const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const FIX = path.join(__dirname, 'fixtures-evm');
const loadFix = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
const ENS = '0xc18360217d8f7ab5e7c516566761ea12ce7f9d72';

test('handlers: an EVM coin gets exchange venues (by its CoinGecko id), network fee and the new fields; failures say No data', async () => {
  const gt = makeClient({ env: { COINGECKO_API_KEY: 'k' }, diskDir: '', minGapMs: 0, fetch: async (url) => {
    if (url.endsWith('/networks/eth/tokens/' + ENS)) return resp(200, loadFix('token.json'));
    if (url.includes('/networks/eth/tokens/' + ENS + '/pools')) return resp(200, loadFix('pools.json'));
    if (url.includes('/trades')) return resp(200, loadFix('trades.json'));
    if (url.includes('/ohlcv/day')) return resp(200, loadFix('ohlcv.json'));
    return resp(404, {});
  } });
  const asked = [];
  const cex = { venues: async (id, px) => { asked.push([id, px]); return pickVenues([tk('Alpha', { converted_last: { usd: px } }), tk('Beta', { converted_last: { usd: px }, cost_to_move_down_usd: 40000 })], { refPrice: px }); } };
  const fees = { quote: async (net, o) => ({ ...FEES, perTxUsd: 0.5, approvalUsd: 0.2, transferUsd: 0.3, native: o.native }) };
  const h = makeHandlers({ gt, cex, fees, now: () => Date.parse('2026-12-12T09:00:00Z') });
  const r = await h.token(ENS, '8704326596646019731884049', '18', 'ip1', 'eth');
  assert.equal(r.status, 200); const b = r.body;
  assert.equal(b.ok, true);
  assert.equal(asked[0][0], 'ethereum-name-service');
  assert.ok(b.cex.exchanges.length >= 1 && b.cex.depthUsd > 0);
  assert.ok(b.venues.cexUsd > 0 && b.networkFee.nowUsd > 0 && b.networkFee.chunkTxs[20] >= 1 ); // chunk transaction counts are given for rates that finish within a year
  assert.deepEqual(b.proof, { status: 'none' });
  assert.ok(b.real <= b.shown && Math.abs(b.feesPct + b.impactPct - b.haircutPct) < 1e-6);
  // failing look-ups never invent anything
  const h2 = makeHandlers({ gt, cex: { venues: async () => { throw new Error('boom'); } }, fees: { quote: async () => null }, now: () => Date.parse('2026-12-12T09:00:00Z') });
  const r2 = await h2.token(ENS, '8704326596646019731884049', '18', 'ip2', 'eth');
  assert.equal(r2.status, 200);
  assert.equal(r2.body.cex, null); assert.equal(r2.body.networkFee, null);
  assert.ok(r2.body.flags.some((f) => f.id === 'cexdown') && r2.body.flags.some((f) => f.id === 'nofee'));
});

test('handlers: Solana proof says source jupiter and compares the on-chain estimate', async () => {
  const { snap, fakeGecko, fakeJup, rawOf } = require('./helpers');
  const J = snap('run1', 'JUP'); const q = J.quotes.find((x) => x.out != null);
  const gt = fakeGecko([J]);
  const h = makeHandlers({ gt, jup: fakeJup([J]), rpc: { balances: async () => ({ accounts: 1, tokens: [] }) }, now: () => Date.parse('2026-12-11T15:00:00Z'), cex: { venues: async () => [] }, fees: { quote: async () => ({ ...FEES, perTxUsd: 0.001, approvalUsd: 0, transferUsd: 0.001 }) } });
  const r = await h.token(J.addr, rawOf(J, q), J.token.decimals, 'ip3');
  assert.equal(r.status, 200);
  assert.equal(r.body.proof.source, 'jupiter'); assert.equal(r.body.proof.status, 'ok');
  assert.ok(Math.abs(r.body.proof.errPct) < 25);
  assert.ok(r.body.networkFee.nowUsd > 0 && r.body.networkFee.nowUsd < 0.01);
});
