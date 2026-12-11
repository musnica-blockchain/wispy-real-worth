'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeClient } = require('../lib/gecko');
const { makeRpc, SOL_MINT } = require('../lib/solana');
const { makeJupiter, USDC } = require('../lib/jupiter');

const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => '' });

test('gecko client: pro base + key header when a key is set', async () => {
  const seen = [];
  const g = makeClient({ env: { COINGECKO_API_KEY: 'test-key' }, diskDir: '', fetch: async (u, o) => { seen.push([u, o.headers]); return resp(200, { ok: 1 }); } });
  await g.get('/networks/solana/tokens/multi/a');
  assert.equal(seen[0][0], 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/multi/a');
  assert.equal(seen[0][1]['x-cg-pro-api-key'], 'test-key');
  assert.equal(g.isPublic, false);
});

test('gecko client: a Demo key on api.coingecko.com goes in the demo header', async () => {
  const seen = [];
  const g = makeClient({ env: { COINGECKO_API_KEY: 'demo-key', COINGECKO_BASE: 'https://api.coingecko.com/api/v3/onchain' }, diskDir: '', fetch: async (u, o) => { seen.push([u, o.headers]); return resp(200, { ok: 1 }); } });
  await g.get('/networks/solana/tokens/multi/a');
  assert.equal(seen[0][1]['x-cg-demo-api-key'], 'demo-key');
  assert.equal(seen[0][1]['x-cg-pro-api-key'], undefined);
});

test('gecko client: public base sends no key and spaces calls out', async () => {
  const times = [];
  const g = makeClient({ env: { COINGECKO_API_KEY: 'ignored', COINGECKO_BASE: 'https://api.geckoterminal.com/api/v2' }, diskDir: '', minGapMs: 60, fetch: async (u, o) => { times.push(Date.now()); assert.equal(o.headers['x-cg-pro-api-key'], undefined); return resp(200, { n: times.length }); } });
  await Promise.all([g.get('/a'), g.get('/b'), g.get('/c')]);
  assert.ok(times[1] - times[0] >= 55 && times[2] - times[1] >= 55);
});

test('gecko client: caches, retries a 429, maps 404, throws on 500 and after repeated 429', async () => {
  let n = 0;
  const g = makeClient({ env: {}, diskDir: '', minGapMs: 0, backoffMs: 5, fetch: async (u) => { n++; if (u.endsWith('/rl') && n === 1) return resp(429, {}); if (u.endsWith('/nf')) return resp(404, {}); if (u.endsWith('/bad')) return resp(500, {}); if (u.endsWith('/always')) return resp(429, {}); return resp(200, { n }); } });
  assert.equal((await g.get('/rl')).n, 2);
  await g.get('/rl'); assert.equal(n, 2, 'second call served from cache');
  assert.equal((await g.get('/nf')).__notFound, true);
  await assert.rejects(g.get('/bad'), /500/);
  await assert.rejects(g.get('/always'), (e) => e.status === 429);
});

const acct = (mint, amount, decimals, extra = {}) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount: String(amount), decimals }, ...extra } } } } });
function rpcWith(handlers, calls = []) {
  return makeRpc({ env: { SOLANA_RPC_URL: 'http://rpc.test' }, retryMs: 1, fetch: async (u, o) => {
    const q = JSON.parse(o.body); calls.push([q.method, q.params]);
    return resp(200, { result: handlers[q.method](q.params) });
  } });
}

test('solana rpc: balances merge accounts of one mint, add native + wrapped SOL, skip empty accounts and NFTs', async () => {
  const calls = [];
  const rpc = rpcWith({
    getBalance: () => ({ value: 2000000000 }),
    getTokenAccountsByOwner: ([, f]) => ({ value: f.programId.startsWith('Tokenkeg')
      ? [acct('MintA', 1500, 6), acct('MintA', 500, 6), acct('MintZero', 0, 6), acct('Nft1', 1, 0), acct(SOL_MINT, 1000000000, 9)]
      : [acct('Mint2022', 42, 9)] }),
  }, calls);
  const b = await rpc.balances('Owner');
  const by = Object.fromEntries(b.tokens.map((t) => [t.mint, t]));
  assert.equal(by.MintA.raw, '2000'); assert.equal(by.MintA.decimals, 6);
  assert.equal(by.Mint2022.raw, '42');
  assert.equal(by[SOL_MINT].raw, '2990000000'); assert.equal(by[SOL_MINT].decimals, 9); // 2 SOL native - 0.01 SOL kept back + 1 wrapped
  assert.equal(b.reservedLamports, '10000000');
  assert.ok(!by.MintZero && !by.Nft1);
  assert.equal(b.accounts, 6);
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['getBalance', 'getTokenAccountsByOwner', 'getTokenAccountsByOwner']);
  assert.ok(calls.filter((c) => c[0] === 'getTokenAccountsByOwner').every((c) => c[1][2].encoding === 'jsonParsed'));
});

test('solana rpc: handles amounts above 2^53 exactly, retries a 429, surfaces errors', async () => {
  const rpc = rpcWith({ getBalance: () => ({ value: 0 }), getTokenAccountsByOwner: ([, f]) => ({ value: f.programId.startsWith('Tokenkeg') ? [acct('Big', '123456789012345678901', 9)] : [] }) });
  assert.equal((await rpc.balances('O')).tokens[0].raw, '123456789012345678901');
  let n = 0;
  const rl = makeRpc({ env: {}, retryMs: 1, fetch: async () => (++n === 1 ? resp(429, {}) : resp(200, { result: { value: 0 } })) });
  assert.equal((await rl.balances('O')).tokens.length, 0);
  const bad = makeRpc({ env: {}, retryMs: 1, fetch: async () => resp(200, { error: { message: 'boom' } }) });
  await assert.rejects(bad.balances('O'), /boom/);
});

test('jupiter: parses a quote, targets USDC, handles no route and a 429', async () => {
  const urls = [];
  let n = 0;
  const j = makeJupiter({ env: {}, gapMs: 0, fetch: async (u) => {
    urls.push(u); n++;
    if (u.includes('amount=111')) return resp(400, {});
    if (u.includes('amount=222') && n < 3) return resp(429, {});
    return resp(200, { outAmount: '12500000', priceImpactPct: '0.0123', routePlan: [{ percent: 100, swapInfo: { label: 'Whirlpool' } }] });
  } });
  const q = await j.quote('MintA', '500');
  assert.equal(q.outUsd, 12.5); assert.ok(Math.abs(q.impactPct - 1.23) < 1e-9); assert.equal(q.route[0].label, 'Whirlpool');
  assert.ok(urls[0].includes('outputMint=' + USDC) && urls[0].includes('inputMint=MintA') && urls[0].includes('amount=500'));
  assert.deepEqual(await j.quote('MintA', '111'), { error: 'no-route' });
  assert.equal((await j.quote('MintA', '222')).outUsd, 12.5);
  const down = makeJupiter({ env: {}, gapMs: 0, fetch: async () => { throw new Error('offline'); } });
  assert.deepEqual(await down.quote('M', '1'), { error: 'unavailable' });
});
