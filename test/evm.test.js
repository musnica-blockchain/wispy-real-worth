'use strict';
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeClient } = require('../lib/gecko');
const { makeHandlers } = require('../lib/handlers');
const { collectToken, pick } = require('../lib/collect');
const { usablePools, isMajorQuote } = require('../lib/estimate');
const { walletPnl, pnlAllowed } = require('../lib/pnl');
const { SAMPLES, isSample } = require('../lib/samples');
const {
  chainOf, EVM_NETWORKS, EVM_NETWORKS_QUERY, WRAPPED_NATIVE, NATIVE_SENTINEL, wrappedAddress,
} = require('../lib/networks');

const FIX = path.join(__dirname, 'fixtures-evm');
const loadFix = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
const BALANCES = loadFix('balances.json');
const ENS_TOKEN = loadFix('token.json');
const ENS_POOLS = loadFix('pools.json');
const ENS_TRADES = loadFix('trades.json');
const ENS_OHLCV = loadFix('ohlcv.json');

const ENS_DAO = '0xFe89cc7aBB2C4183683ab71653C4cdc9B02D44b7';
const ENS_MINT = '0xc18360217d8f7ab5e7c516566761ea12ce7f9d72';
const ENS_RAW = '8704326596646019731884049';
const ENS_POOL0 = '0x92560c178ce069cc014138ed3c2f5221ba71f58a';
const NOW = Date.parse('2026-12-12T09:00:00Z');

const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => '' });

function evmFetch(urls = [], extra = {}) {
  return async (url) => {
    urls.push(url);
    if (extra.onUrl) { const r = extra.onUrl(url); if (r) return r; }
    if (url.includes('/wallets/') && url.includes('/balances')) return resp(200, BALANCES);
    if (url.includes('/wallets/') && url.includes('/pnl')) return extra.pnl ? resp(200, extra.pnl) : resp(404, {});
    if (url.endsWith('/networks/eth/tokens/' + ENS_MINT)) return resp(200, ENS_TOKEN);
    if (url.includes('/networks/eth/tokens/' + ENS_MINT + '/pools')) return resp(200, ENS_POOLS);
    if (url.includes('/networks/eth/pools/' + ENS_POOL0 + '/trades')) return resp(200, ENS_TRADES);
    if (url.includes('/networks/eth/pools/' + ENS_POOL0 + '/ohlcv/day')) return resp(200, ENS_OHLCV);
    return resp(404, {});
  };
}

function makeEvmClient(urls = [], extra = {}) {
  return makeClient({
    env: { COINGECKO_API_KEY: 'analyst-test-key' },
    diskDir: '',
    minGapMs: 0,
    fetch: evmFetch(urls, extra),
  });
}

test('address detection: EVM hex, Solana base58, and 400 Not a wallet address for anything else', async () => {
  assert.equal(chainOf(ENS_DAO), 'evm');
  assert.equal(chainOf(ENS_DAO.toLowerCase()), 'evm');
  assert.equal(chainOf('GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ'), 'solana');
  for (const bad of ['', 'nope', '0x1234', '0x' + 'g'.repeat(40), '0x' + 'a'.repeat(41), 'O'.repeat(35)]) {
    assert.equal(chainOf(bad), null, bad);
  }
  const h = makeHandlers({ gt: makeEvmClient(), rpc: { balances: async () => ({ accounts: 0, tokens: [] }) }, jup: { quote: async () => ({ error: 'no-route' }) } });
  const r = await h.wallet('not-an-address');
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: 'Not a wallet address' });
  // token endpoint validates network and address kind per network
  assert.equal((await h.token(ENS_MINT, '1000', 18, 'x', 'fantom')).status, 400);
  assert.equal((await h.token(ENS_MINT, '1000', 18, 'x', 'solana')).status, 400);
  assert.equal((await h.token('GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ', '1000', 9, 'x', 'eth')).status, 400);
});

test('EVM wallet: ONE balances call, maps fixture holdings, excludes <$1 and unpriced, sorts by value, caps MAX_CHECKED', async () => {
  const urls = [];
  const gt = makeEvmClient(urls);
  const rpcCalls = [];
  const h = makeHandlers({ gt, rpc: { balances: async () => { rpcCalls.push(1); return { accounts: 0, tokens: [] }; } }, now: () => NOW });
  const r = await h.wallet(ENS_DAO);
  assert.equal(r.status, 200);
  assert.equal(rpcCalls.length, 0, 'EVM wallet never touches Solana RPC');
  const balCalls = urls.filter((u) => u.includes('/balances'));
  assert.equal(balCalls.length, 1);
  assert.equal(balCalls[0], 'https://pro-api.coingecko.com/api/v3/onchain/wallets/' + ENS_DAO + '/balances?networks=' + EVM_NETWORKS_QUERY);

  const b = r.body;
  assert.equal(b.chain, 'evm');
  assert.equal(b.credit, 'Data by CoinGecko API');
  // In balances.json: 9 holdings >= $1, 41 dust < $1, 259 total_holdings
  assert.equal(b.holdings.length, 9);
  assert.equal(b.counts.coins, 259);
  assert.equal(b.counts.priced, 9);
  assert.equal(b.counts.unpriced, 250);
  assert.equal(b.counts.notChecked, 0);
  assert.equal(b.counts.pnl, false);

  // Sorted by value descending: ENS #1, ETH #2, USDC #3, SYND #4, USDT (polygon_pos) #5
  assert.deepEqual(b.holdings.slice(0, 5).map((x) => [x.symbol, x.network]), [
    ['ENS', 'eth'], ['ETH', 'eth'], ['USDC', 'eth'], ['SYND', 'eth'], ['USDT', 'polygon_pos'],
  ]);
  for (let i = 1; i < b.holdings.length; i++) {
    assert.ok(b.holdings[i - 1].shown >= b.holdings[i].shown, 'sorted by shown desc');
  }

  // Native ETH mapped to WETH for pool lookups, symbol stays ETH
  const eth = b.holdings.find((x) => x.symbol === 'ETH');
  assert.equal(eth.mint, WRAPPED_NATIVE.eth);
  assert.equal(eth.network, 'eth');
  assert.equal(eth.kind, 'coin');
  assert.equal(eth.check, true);
  assert.ok(eth.shown > 6e6 && eth.reserve > 6e8);

  // Stablecoins are cash and pegged to $1 within 1%
  const usdc = b.holdings.find((x) => x.symbol === 'USDC');
  assert.equal(usdc.kind, 'cash');
  assert.equal(usdc.price, 1);
  assert.equal(usdc.check, false);
  const usdt = b.holdings.find((x) => x.symbol === 'USDT');
  assert.equal(usdt.network, 'polygon_pos');
  assert.equal(usdt.kind, 'cash');
  assert.equal(usdt.price, 1);
  assert.equal(usdt.check, false);

  // Every holding has the full required shape + network
  for (const x of b.holdings) {
    assert.ok(typeof x.mint === 'string' && x.mint.startsWith('0x'));
    assert.ok(EVM_NETWORKS.includes(x.network));
    assert.ok(x.shown >= 1 && x.price > 0 && x.amount > 0);
    assert.equal(typeof x.raw, 'string');
    assert.equal(typeof x.decimals, 'number');
    assert.equal(typeof x.reserve, 'number');
    assert.equal(typeof x.volume24, 'number');
    assert.ok(x.kind === 'coin' || x.kind === 'cash');
  }
});

test('EVM wallet: Analyst key errors (missing key, demo key, 400/401) return clear error and never invent results', async () => {
  const noKey = makeClient({ env: {}, diskDir: '', minGapMs: 0, fetch: async () => resp(404, {}) });
  const hNoKey = makeHandlers({ gt: noKey });
  const r1 = await hNoKey.wallet(ENS_DAO);
  assert.equal(r1.status, 401);
  assert.deepEqual(r1.body, { error: 'EVM needs the CoinGecko Analyst key' });

  const demo = makeClient({ env: { COINGECKO_API_KEY: 'd', COINGECKO_BASE: 'https://api.coingecko.com/api/v3/onchain' }, diskDir: '', minGapMs: 0, fetch: async () => resp(401, {}) });
  const hDemo = makeHandlers({ gt: demo });
  assert.deepEqual((await hDemo.wallet(ENS_DAO)).body, { error: 'EVM needs the CoinGecko Analyst key' });

  for (const code of [400, 401]) {
    const bad = makeClient({ env: { COINGECKO_API_KEY: 'starter' }, diskDir: '', minGapMs: 0, fetch: async () => resp(code, { error: 'plan' }) });
    const hBad = makeHandlers({ gt: bad });
    const r = await hBad.wallet(ENS_DAO);
    assert.equal(r.status, code);
    assert.deepEqual(r.body, { error: 'EVM needs the CoinGecko Analyst key' });
  }
});

test('EVM wallet: caps checked coins at MAX_CHECKED (12), drops null value_usd, merges native + wrapped', async () => {
  const many = [];
  for (let i = 0; i < 16; i++) {
    many.push({
      network: 'eth', address: '0x' + String(i + 1).padStart(40, '0'), token_type: 'erc20',
      name: 'Tok' + i, symbol: 'T' + i, decimals: 18,
      balance_raw: '100000000000000000000', balance: '100', price_usd: String(20 - i), value_usd: String((20 - i) * 100),
      total_reserve_in_usd: '500000',
    });
  }
  // Unpriced (value_usd: null) + native ETH + WETH on eth (merged)
  many.push({ network: 'eth', address: '0x' + '9'.repeat(40), token_type: 'erc20', name: 'Null', symbol: 'NUL', decimals: 18, balance_raw: '1000000000000000000', balance: '1', price_usd: null, value_usd: null, total_reserve_in_usd: '0' });
  many.push({ network: 'eth', address: NATIVE_SENTINEL, token_type: 'native', name: 'Ether', symbol: 'ETH', decimals: 18, balance_raw: '1000000000000000000', balance: '1', price_usd: '2000', value_usd: '2000', total_reserve_in_usd: '1e8' });
  many.push({ network: 'eth', address: WRAPPED_NATIVE.eth, token_type: 'erc20', name: 'Wrapped Ether', symbol: 'WETH', decimals: 18, balance_raw: '2000000000000000000', balance: '2', price_usd: '2000', value_usd: '4000', total_reserve_in_usd: '1e8' });

  const gt = makeClient({ env: { COINGECKO_API_KEY: 'k' }, diskDir: '', minGapMs: 0, fetch: async () => resp(200, { data: { attributes: { total_holdings: 19, balances: many } } }) });
  const h = makeHandlers({ gt });
  const r = await h.wallet(ENS_DAO);
  assert.equal(r.status, 200);
  assert.equal(r.body.holdings.filter((x) => x.check).length, 12);
  assert.equal(r.body.counts.notChecked, 5); // 16 + 1 merged ETH = 17 coins, 12 checked, 5 notChecked
  const eth = r.body.holdings.find((x) => x.mint === WRAPPED_NATIVE.eth);
  assert.equal(eth.raw, '3000000000000000000');
  assert.equal(eth.amount, 3);
  assert.equal(eth.shown, 6000);
  assert.equal(eth.symbol, 'ETH');
});

test('Solana wallet holdings include network: "solana"', async () => {
  const { snap, fakeGecko, fakeJup, rawOf } = require('./helpers');
  const JUPC = snap('run1', 'JUP');
  const q = JUPC.quotes.find((x) => x.out != null);
  const h = makeHandlers({
    gt: fakeGecko([JUPC]),
    jup: fakeJup([JUPC]),
    rpc: { balances: async () => ({ accounts: 1, tokens: [{ mint: JUPC.addr, raw: rawOf(JUPC, q), decimals: JUPC.token.decimals }] }) },
  });
  const r = await h.wallet('GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ');
  assert.equal(r.status, 200);
  assert.equal(r.body.chain, 'solana');
  assert.equal(r.body.holdings[0].network, 'solana');
});

test('native -> wrapped mapping covers all 7 EVM networks and collectToken uses /networks/{network}/... paths', async () => {
  const expected = {
    eth: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    base: '0x4200000000000000000000000000000000000006',
    optimism: '0x4200000000000000000000000000000000000006',
    arbitrum: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    bsc: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    polygon_pos: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270',
    avax: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7',
  };
  for (const [net, addr] of Object.entries(expected)) {
    assert.equal(wrappedAddress(NATIVE_SENTINEL, net), addr.toLowerCase(), net);
    const urls = [];
    const gt = makeClient({
      env: { COINGECKO_API_KEY: 'k' }, diskDir: '', minGapMs: 0,
      fetch: async (u) => {
        urls.push(u);
        if (u.endsWith('/tokens/' + addr.toLowerCase())) return resp(200, { data: { attributes: { address: addr.toLowerCase(), symbol: 'W', name: 'Wrapped', price_usd: '100', total_reserve_in_usd: '1000000' } } });
        if (u.includes('/pools?page=1')) return resp(200, { data: [] });
        return resp(404, {});
      },
    });
    const jupCalls = [];
    await collectToken(NATIVE_SENTINEL, { gt, jup: { quote: async () => { jupCalls.push(1); } }, raw: '1000000000000000000', network: net });
    assert.ok(urls.some((u) => u.endsWith('/networks/' + net + '/tokens/' + addr.toLowerCase())), net + ' token path');
    assert.ok(urls.some((u) => u.endsWith('/networks/' + net + '/tokens/' + addr.toLowerCase() + '/pools?page=1')), net + ' pools path');
    assert.equal(jupCalls.length, 0, 'Jupiter is Solana-only');
  }

  // pick strips polygon_pos_ prefix cleanly (with underscore in network name)
  const p = pick({
    relationships: {
      dex: { data: { id: 'uniswap-v3-polygon-pos' } },
      base_token: { data: { id: 'polygon_pos_0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270' } },
      quote_token: { data: { id: 'polygon_pos_0x3c499c542cef5e3811e1192ce70d8cc03d5c3359' } },
    },
    attributes: { address: '0xAbCd', name: 'WPOL / USDC 0.05%', reserve_in_usd: '100000' },
  }, 'polygon_pos');
  assert.equal(p.base, WRAPPED_NATIVE.polygon_pos);
  assert.equal(p.quote, '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359');
  assert.equal(p.address, '0xabcd');
});

test('major-quote and stablecoin rules on EVM: wrapped native, all 8 USD stables within 2% of $1, rejects depegged/wrong-chain/unknown', () => {
  // Wrapped native on its own network
  assert.equal(isMajorQuote(WRAPPED_NATIVE.eth, { network: 'eth' }), true);
  assert.equal(isMajorQuote(WRAPPED_NATIVE.eth, { network: 'base' }), false, 'eth WETH is not base WETH');
  assert.equal(isMajorQuote(WRAPPED_NATIVE.base, { network: 'base' }), true);
  // Uniswap v4 zero-address native ETH
  assert.equal(isMajorQuote('0x0000000000000000000000000000000000000000', { network: 'eth' }), true);

  // All 8 stablecoin symbols within 2% of $1
  for (const sym of ['USDC', 'USDT', 'DAI', 'USDC.e', 'USDbC', 'FDUSD', 'USDe', 'PYUSD']) {
    assert.equal(isMajorQuote('0x' + '1'.repeat(40), { network: 'eth', symbol: sym, price: 1.0 }), true, sym + ' at $1');
    assert.equal(isMajorQuote('0x' + '1'.repeat(40), { network: 'eth', symbol: sym, price: 0.985 }), true, sym + ' at $0.985');
    assert.equal(isMajorQuote('0x' + '1'.repeat(40), { network: 'eth', symbol: sym, price: 1.019 }), true, sym + ' at $1.019');
    assert.equal(isMajorQuote('0x' + '1'.repeat(40), { network: 'eth', symbol: sym, price: 0.97 }), false, sym + ' depegged $0.97');
    assert.equal(isMajorQuote('0x' + '1'.repeat(40), { network: 'eth', symbol: sym, price: 1.03 }), false, sym + ' depegged $1.03');
  }
  assert.equal(isMajorQuote('0x' + '1'.repeat(40), { network: 'eth', symbol: 'FAKE', price: 1.0 }), false, 'unknown symbol at $1 rejected');

  // Selling WETH only uses stablecoin-paired pools, not WETH/ENS or WETH/ETH
  const wethPools = [
    { address: '0x1', dex: 'uniswap_v3', name: 'WETH / USDC 0.05%', base: WRAPPED_NATIVE.eth, quote: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', base_token_price_usd: '1460', quote_token_price_usd: '0.999', reserve_in_usd: '5000000' },
    { address: '0x2', dex: 'uniswap_v3', name: 'WETH / ENS 0.3%', base: WRAPPED_NATIVE.eth, quote: ENS_MINT, base_token_price_usd: '1460', quote_token_price_usd: '2.76', reserve_in_usd: '500000' },
    { address: '0x3', dex: 'uniswap_v3', name: 'WETH / USDC 0.05%', base: WRAPPED_NATIVE.eth, quote: '0xdead', base_token_price_usd: '1460', quote_token_price_usd: '0.50', reserve_in_usd: '5000000' },
  ];
  const ups = usablePools(WRAPPED_NATIVE.eth, wethPools, 'eth');
  assert.equal(ups.length, 1);
  assert.equal(ups[0].addr, '0x1');
  assert.equal(ups[0].viaSol, false);
});

test('full EVM token analysis from real ENS fixtures: shown, real, plan, flags, proof {status:"none"}', async () => {
  const urls = [];
  const gt = makeEvmClient(urls);
  const jupCalls = [];
  const h = makeHandlers({ gt, jup: { quote: async () => { jupCalls.push(1); return { outUsd: 1, route: [], at: NOW }; } }, now: () => NOW });

  // Full ENS DAO position: 8,704,326.6 ENS (~$24.04M) against ~$575k of DEX liquidity
  const r = await h.token(ENS_MINT, ENS_RAW, 18, 'x', 'eth');
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.ok, true);
  assert.equal(b.kind, 'coin');
  assert.equal(b.network, 'eth');
  assert.equal(b.symbol, 'ENS');
  assert.deepEqual(b.proof, { status: 'none' });
  assert.equal(jupCalls.length, 0);

  // Check CoinGecko paths all used /networks/eth/...
  assert.ok(urls.some((u) => u.endsWith('/networks/eth/tokens/' + ENS_MINT)));
  assert.ok(urls.some((u) => u.endsWith('/networks/eth/tokens/' + ENS_MINT + '/pools?page=1')));
  assert.ok(urls.some((u) => u.endsWith('/networks/eth/pools/' + ENS_POOL0 + '/trades')));
  assert.ok(urls.some((u) => u.includes('/networks/eth/pools/' + ENS_POOL0 + '/ohlcv/day')));

  // Check numbers: ~$24.04M shown, ~$286k real (>98% haircut), 8 usable clean pools (6 WETH/ETH + 2 USDC within 25%), 7-day OHLCV volume, >90 days exit plan
  assert.ok(b.shown > 24e6 && b.shown < 24.1e6, 'shown ' + b.shown);
  assert.ok(b.real > 200000 && b.real < 350000, 'real ' + b.real);
  assert.ok(b.haircutPct > 98 && b.haircutPct < 100, 'haircutPct ' + b.haircutPct);
  assert.equal(b.pools, 8);
  assert.ok(b.liquidity > 570000 && b.liquidity < 600000, 'liquidity ' + b.liquidity);
  assert.ok(b.volume7 > 10000, 'volume7 ' + b.volume7);
  assert.equal(b.volume7Days, 7);
  assert.deepEqual(Object.keys(b.plan).sort(), ['0.5', '1', '1.5', '10', '100', '14', '2', '20', '28', '3', '35', '4', '5', '50', '7', '75']);
  assert.ok(b.plan[20] === null || b.plan[20].days > 90, 'big bag takes months');
  assert.equal(b.plan[1], null, '>365 days is No data');
  assert.ok(b.flags.some((f) => f.id === 'ceiling'));
  assert.ok(b.flags.some((f) => f.id === 'size'));

  // Smaller position (1,000 ENS ~= $2,761): low impact, normal exit plan with chunk simulation
  const small = (await h.token(ENS_MINT, '1000000000000000000000', 18, 'x', 'eth')).body;
  assert.equal(small.ok, true);
  assert.ok(small.shown > 2700 && small.shown < 2800);
  assert.ok(small.real > 2600 && small.real < small.shown);
  assert.ok(small.haircutPct > 0.2 && small.haircutPct < 5, 'small haircut ' + small.haircutPct);
  assert.ok(small.plan[10].days >= 1 && small.plan[10].days <= 10);
  assert.ok(small.plan[10].chunkedRealUsd <= small.shown);
  assert.deepEqual(small.proof, { status: 'none' });
});

test('EVM stablecoin via /api/token is cash with real = shown, 1 CoinGecko call, proof {status:"none"}', async () => {
  const urls = [];
  const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  const gt = makeClient({
    env: { COINGECKO_API_KEY: 'k' }, diskDir: '', minGapMs: 0,
    fetch: async (u) => {
      urls.push(u);
      if (u.endsWith('/networks/eth/tokens/' + usdc)) return resp(200, { data: { attributes: { address: usdc, symbol: 'USDC', name: 'USD Coin', price_usd: '0.9967', decimals: 6 } } });
      return resp(404, {});
    },
  });
  const h = makeHandlers({ gt });
  const r = await h.token(usdc, '2500000000', 6, 'x', 'eth');
  assert.equal(r.status, 200);
  assert.equal(r.body.kind, 'cash');
  assert.equal(r.body.real, 2500);
  assert.equal(r.body.shown, 2500);
  assert.deepEqual(r.body.proof, { status: 'none' });
  assert.equal(urls.length, 1);
});

test('EVM wallet PnL and ENS DAO sample: uses EVM networks list, respects PNL_WALLETS, Solana stays first in SAMPLES', async () => {
  // Solana samples stay first; ENS DAO sample is present with its own ENS name as the source
  assert.equal(chainOf(SAMPLES[0].address), 'solana');
  const ensSample = SAMPLES.find((s) => s.id === 'ens');
  assert.ok(ensSample);
  assert.equal(ensSample.address, ENS_DAO);
  assert.match(ensSample.source, /^https:\/\/app\.ens\.domains\/wallet\.ensdao\.eth$/); // the DAO's own ENS name resolves to this address
  assert.equal(isSample(ENS_DAO), true);
  assert.equal(isSample(ENS_DAO.toLowerCase()), true);
  assert.equal(pnlAllowed(ENS_DAO, {}), true);
  assert.equal(pnlAllowed('0x' + '1'.repeat(40), {}), false);
  assert.equal(pnlAllowed('0x' + '1'.repeat(40), { PNL_WALLETS: 'all' }), true);

  const pnlFixture = {
    data: {
      attributes: {
        token_stats: [
          { network: 'eth', address: ENS_MINT, average_buy_price_usd: '1.5', total_buy_usd: '13000000', total_sell_usd: '0', total_buy_count: 2, total_sell_count: 0, realized_pnl_usd: '0', unrealized_pnl_usd: '11000000' },
          { network: 'solana', address: 'IgnoredSolMint', average_buy_price_usd: '10' },
        ],
      },
    },
  };
  const urls = [];
  const gt = makeEvmClient(urls, { pnl: pnlFixture });
  const m = await walletPnl(gt, ENS_DAO, {});
  assert.ok(urls.some((u) => u.includes('/wallets/' + ENS_DAO + '/pnl?networks=' + EVM_NETWORKS_QUERY)));
  assert.equal(m.get('eth:' + ENS_MINT).avgBuyUsd, 1.5);
  assert.equal(m.has('solana:IgnoredSolMint'), false);

  // End-to-end: PnL lands on the ENS holding in /api/wallet
  const h = makeHandlers({ gt, now: () => NOW });
  const w = (await h.wallet(ENS_DAO)).body;
  assert.equal(w.counts.pnl, true);
  const ensHolding = w.holdings.find((x) => x.mint === ENS_MINT);
  assert.ok(ensHolding.pnl && ensHolding.pnl.avgBuyUsd === 1.5);
  assert.ok(Math.abs(ensHolding.pnl.costUsd - 1.5 * ensHolding.amount) < 1e-3);
});

test('api/token.js forwards &network= query parameter and defaults to solana', async () => {
  const tokenRoute = require('../api/token');
  const runReq = (url) => new Promise((resolve) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, body: JSON.parse(body) }); },
    };
    tokenRoute({ url, headers: {} }, res);
  });
  const badNet = await runReq('/api/token?mint=' + ENS_MINT + '&raw=1000&decimals=18&network=fantom');
  assert.equal(badNet.status, 400);
  const defaultSol = await runReq('/api/token?mint=' + ENS_MINT + '&raw=1000&decimals=18');
  assert.equal(defaultSol.status, 400, 'EVM address without &network= fails Solana validation');
});
