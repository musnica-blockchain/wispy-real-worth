'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeHandlers } = require('../lib/handlers');
const { STABLES } = require('../lib/estimate');
const { snap, fakeGecko, fakeJup, rawOf } = require('./helpers');

const SOLANA = snap('run1', 'SOL'); const JUPC = snap('run1', 'JUP'); const BONK = snap('run1', 'BONK');
const USDC = [...STABLES][0];
const OWNER = 'GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ';
const holding = (s, q = s.quotes.find((x) => x.out != null)) => ({ mint: s.addr, raw: rawOf(s, q), decimals: s.token.decimals });
const rpcOf = (tokens) => ({ balances: async () => ({ accounts: tokens.length, tokens }) });
function setup(tokens, extra = {}) {
  const snaps = [SOLANA, JUPC, BONK];
  const gt = fakeGecko(snaps); const jup = fakeJup(snaps);
  const h = makeHandlers({ gt, jup, rpc: rpcOf(tokens), now: () => Date.parse('2026-12-11T15:00:00Z'), ...extra });
  return { h, gt, jup };
}

test('wallet: bad address is a 400, empty wallet is an empty list', async () => {
  const { h } = setup([]);
  assert.equal((await h.wallet('nope')).status, 400);
  const r = await h.wallet(OWNER);
  assert.equal(r.status, 200); assert.equal(r.body.empty, true); assert.deepEqual(r.body.holdings, []);
});

test('wallet: prices every holding with one multi call, ranks by what can really be sold, drops unpriced coins', async () => {
  const toks = [holding(JUPC), holding(SOLANA), holding(BONK), { mint: 'Zzz1111111111111111111111111111111111111111', raw: '5', decimals: 0 }];
  const { h, gt } = setup(toks);
  const r = await h.wallet(OWNER);
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.holdings.length, 3);
  assert.equal(b.counts.unpriced, 1);
  assert.equal(gt.calls.filter((c) => c.includes('/multi/')).length, 1);
  for (const x of b.holdings) { assert.ok(x.price > 0 && x.shown > 0 && x.amount > 0); assert.equal(x.check, true); assert.equal(x.kind, 'coin'); }
  const shownOrder = b.holdings.map((x) => Math.min(x.shown, x.reserve));
  assert.deepEqual(shownOrder, shownOrder.slice().sort((a, c) => c - a));
  assert.equal(b.credit, 'Data by CoinGecko API');
});

test('wallet: stablecoins are cash and are not sent for checking; tiny bags are counted but not checked', async () => {
  const usdc = { mint: USDC, raw: '1000000000', decimals: 6 };
  const { h } = setup([usdc, { ...holding(BONK), raw: '1' }]);
  const snaps = [SOLANA, JUPC, BONK]; // USDC is not in the fixtures: give the fake a price for it
  const gt = fakeGecko(snaps); const base = gt.get;
  gt.get = async (p) => (p.includes('/multi/') ? { data: [{ attributes: { address: USDC, name: 'USD Coin', symbol: 'USDC', decimals: 6, price_usd: '1', total_reserve_in_usd: '1e9', volume_usd: { h24: '1e9' } } }, ...(await base(p)).data] } : base(p));
  const h2 = makeHandlers({ gt, jup: fakeJup(snaps), rpc: rpcOf([usdc, { ...holding(BONK), raw: '1' }]) });
  const b = (await h2.wallet(OWNER)).body;
  const cash = b.holdings.find((x) => x.mint === USDC);
  assert.equal(cash.kind, 'cash'); assert.equal(cash.check, false); assert.equal(cash.shown, 1000);
  assert.equal(b.holdings.find((x) => x.mint === BONK.addr).check, false);
  assert.equal(b.counts.notChecked, 1);
  void h;
});

test('wallet: at most 12 coins get a full check', async () => {
  const toks = [holding(JUPC), holding(SOLANA), holding(BONK)];
  const many = []; const gt = fakeGecko([SOLANA, JUPC, BONK]); const base = gt.get;
  for (let i = 0; i < 20; i++) many.push({ mint: 'Fake' + String(i).padStart(2, '0') + '1'.repeat(30), raw: '1000000', decimals: 6 });
  gt.get = async (p) => (p.includes('/multi/') ? { data: many.map((m, i) => ({ attributes: { address: m.mint, name: 'F' + i, symbol: 'F' + i, decimals: 6, price_usd: '5', total_reserve_in_usd: String(1e6 + i), volume_usd: { h24: '1000' } } })) } : base(p));
  const h = makeHandlers({ gt, jup: fakeJup([]), rpc: rpcOf(many.concat(toks.slice(0, 0))) });
  const b = (await h.wallet(OWNER)).body;
  assert.equal(b.holdings.filter((x) => x.check).length, 12);
  assert.equal(b.counts.notChecked, 8);
});

test('wallet: Solana RPC down -> 502 with a calm message; CoinGecko busy -> 429; short cache; visitor limit', async () => {
  const h = makeHandlers({ gt: fakeGecko([]), jup: fakeJup([]), rpc: { balances: async () => { throw new Error('Solana RPC rate limit'); } } });
  const r = await h.wallet(OWNER); assert.equal(r.status, 502); assert.match(r.body.error, /Try again/);
  const busy = makeHandlers({ gt: { get: async () => { const e = new Error('CoinGecko rate limit, try again in a minute'); e.status = 429; throw e; } }, jup: fakeJup([]), rpc: rpcOf([holding(JUPC)]) });
  assert.equal((await busy.wallet(OWNER)).status, 429);
  const { h: h3, gt } = setup([holding(JUPC)]);
  await h3.wallet(OWNER); const n = gt.calls.length; await h3.wallet(OWNER);
  assert.equal(gt.calls.length, n, 'second look-up is served from the cache');
  const lim = setup([holding(JUPC)], { walletsPerMinute: 2 }).h;
  for (let i = 0; i < 2; i++) await lim.wallet('A'.repeat(32 + i), 'ip');
  assert.equal((await lim.wallet('A'.repeat(36), 'ip')).status, 429);
});

test('token: validates input', async () => {
  const { h } = setup([]);
  for (const [m, r, d] of [['bad', '5', '6'], [JUPC.addr, '0', '6'], [JUPC.addr, '1e9', '6'], [JUPC.addr, '5', '40'], [JUPC.addr, '-5', '6']]) assert.equal((await h.token(m, r, d)).status, 400, [m, r, d].join());
});

test('token: estimate + proof, with the miss against the Jupiter quote', async () => {
  const { h, jup } = setup([]);
  const x = holding(JUPC); const q = JUPC.quotes.find((y) => y.out != null);
  const r = await h.token(x.mint, x.raw, x.decimals);
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.ok, true); assert.equal(b.kind, 'coin');
  assert.ok(b.real > 0 && b.real <= b.shown);
  assert.equal(b.proof.status, 'ok'); assert.equal(b.proof.jupiterUsd, q.out);
  assert.ok(Math.abs(b.proof.errPct - (100 * (b.real - q.out)) / q.out) < 1e-9);
  assert.ok(Math.abs(b.proof.errPct) < 15);
  assert.deepEqual(Object.keys(b.plan).sort(), ['0.5', '1', '1.5', '10', '100', '14', '2', '20', '28', '3', '35', '4', '5', '50', '7', '75']);
  assert.equal(jup.calls[0][1], x.raw, 'the quote is for exactly the same raw amount');
  assert.equal(b.credit, 'Data by CoinGecko API');
});

test('token: order of calls keeps the quote close to the price snapshot (info, pools, quote, then trades)', async () => {
  const order = [];
  const snaps = [JUPC]; const gt = fakeGecko(snaps); const g0 = gt.get; gt.get = async (p) => { order.push(p.includes('/ohlcv') ? 'ohlcv' : p.includes('/trades') ? 'trades' : p.includes('/pools') ? 'pools' : 'info'); return g0(p); };
  const jup = { quote: async () => { order.push('quote'); return { outUsd: 1, route: [], at: Date.now() }; } };
  const h = makeHandlers({ gt, jup, rpc: rpcOf([]) });
  const x = holding(JUPC); await h.token(x.mint, x.raw, x.decimals);
  assert.deepEqual(order.slice(0, 3), ['info', 'pools', 'quote']);
  assert.ok(order.slice(3).every((o) => o === 'trades' || o === 'ohlcv') && order.length > 3 && order.length <= 9);
  assert.ok(order.indexOf('ohlcv') === -1 || order.indexOf('ohlcv') > order.lastIndexOf('trades'), 'volume history is read after the trades');
});

test('token: unknown coin and no route are reported, never invented', async () => {
  const { h } = setup([]);
  const r = await h.token('Q'.repeat(44), '1000', 6);
  assert.equal(r.status, 200); assert.equal(r.body.ok, false); assert.match(r.body.reason, /no on-chain data/);
  const gt = fakeGecko([JUPC]); const h2 = makeHandlers({ gt, jup: { quote: async () => ({ error: 'no-route' }) }, rpc: rpcOf([]) });
  const x = holding(JUPC); const b = (await h2.token(x.mint, x.raw, x.decimals)).body;
  assert.equal(b.ok, true); assert.equal(b.proof.status, 'no-route'); assert.equal(b.proof.errPct, undefined);
});

test('token: stablecoin is cash with real = shown, no Jupiter call and no pool/trade calls', async () => {
  const asked = [];
  const gt = { get: async (p) => (asked.push(p), p.endsWith('/tokens/' + USDC) ? { data: { attributes: { symbol: 'USDC', name: 'USD Coin', price_usd: '0.9998', decimals: 6 } } } : { __notFound: true }) };
  const jup = fakeJup([]);
  const h = makeHandlers({ gt, jup, rpc: rpcOf([]) });
  const b = (await h.token(USDC, '2500000000', 6)).body;
  assert.equal(b.kind, 'cash'); assert.equal(b.real, b.shown); assert.equal(jup.calls.length, 0);
  assert.deepEqual(asked, ['/networks/solana/tokens/' + USDC], 'one CoinGecko call only');
});

test('token: cache, shared in-flight work, visitor limit, outage and busy answers', async () => {
  const { h, gt, jup } = setup([]); const x = holding(JUPC);
  await Promise.all([h.token(x.mint, x.raw, x.decimals), h.token(x.mint, x.raw, x.decimals)]);
  assert.equal(jup.calls.length, 1, 'two visitors, one run');
  const n = gt.calls.length; await h.token(x.mint, x.raw, x.decimals); assert.equal(gt.calls.length, n);
  const lim = makeHandlers({ gt: fakeGecko([JUPC]), jup: fakeJup([JUPC]), rpc: rpcOf([]), tokensPerMinute: 1 });
  assert.equal((await lim.token(x.mint, '1000000', 6, 'ip')).status, 200);
  assert.equal((await lim.token(x.mint, '2000000', 6, 'ip')).status, 429);
  const down = makeHandlers({ gt: { get: async () => { throw new Error('offline'); } }, jup: fakeJup([]), rpc: rpcOf([]) });
  assert.equal((await down.token(x.mint, x.raw, 6)).status, 502);
  const busy = makeHandlers({ gt: { get: async () => { const e = new Error('rate limit'); e.status = 429; throw e; } }, jup: fakeJup([]), rpc: rpcOf([]) });
  assert.equal((await busy.token(x.mint, x.raw, 6)).status, 429);
});

test('token: reuses the price the wallet look-up just read (one CoinGecko call fewer per coin), and fetches only the trades it needs', async () => {
  const { h, gt } = setup([holding(JUPC)]);
  await h.wallet(OWNER);
  const before = gt.calls.length;
  const x = holding(JUPC); const r = await h.token(x.mint, x.raw, x.decimals);
  assert.equal(r.body.ok, true);
  const mine = gt.calls.slice(before);
  assert.ok(!mine.some((c) => /tokens\/[^/]+$/.test(c)), 'no separate coin call: ' + mine.join(' '));
  assert.ok(mine.some((c) => c.includes('/pools?page=1')));
  const trades = mine.filter((c) => c.includes('/trades')).length;
  assert.ok(trades >= 1 && trades <= 3);
});
