'use strict';
// Bitcoin / Tron / TON / Sui / Hyperliquid addresses, manual lists, coin search and the exchange-only token path. All fetches are mocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../lib/networks');
const { makeNative, parseItems, parseAmount, btcVbytes } = require('../lib/native');
const { makeHandlers } = require('../lib/handlers');
const { pickVenues } = require('../lib/cex');

const BTC = ['bc1ql49ydapnjafl5t2cp9zqpjwe6pdgmxy98859v2', 'bc1pdwu79dady576y3fupmm82m3g7p2p9f6hgyeqy0tdg7ztxg7xrayqlkl8j9', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'];
const TRON = 'TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9';
const TON_F = 'EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N';
const TON_RAW = '0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8';
const SUI = '0x02a212de6a9dfa3a69e22387acfbafbb1a9e591bd9d636e7895dcfc8de05f331';
const EVM = '0xfefefefefefefefefefefefefefefefefefefefe';
const flip = (a) => a.slice(0, -1) + (a.slice(-1) === 'q' ? 'p' : 'q');

test('every address type validates, with real checksums', () => {
  assert.equal(N.chainOf(BTC[0]), 'bitcoin');   // bech32 (bc1q)
  assert.equal(N.chainOf(BTC[1]), 'bitcoin');   // bech32m (bc1p taproot)
  assert.equal(N.chainOf(BTC[2]), 'bitcoin');   // P2PKH
  assert.equal(N.chainOf(BTC[3]), 'bitcoin');   // P2SH
  assert.equal(N.chainOf(BTC[0].toUpperCase()), 'bitcoin');
  assert.equal(N.chainOf(TRON), 'tron');
  assert.equal(N.chainOf(TON_F), 'ton');
  assert.equal(N.chainOf(TON_RAW), 'ton');
  assert.equal(N.chainOf(SUI), 'sui');
  assert.equal(N.chainOf(EVM), 'evm');
  assert.equal(N.chainOf('GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ'), 'solana');
});

test('bad checksums, mixed case, wrong type and wrong length are refused', () => {
  const bad = [
    BTC[0].slice(0, -1) + (BTC[0].endsWith('2') ? '3' : '2'),  // bech32 checksum broken
    BTC[1].slice(0, -1) + (BTC[1].endsWith('8') ? '9' : '8'),  // bech32m checksum broken
    BTC[0].slice(0, 10) + BTC[0].slice(10, 11).toUpperCase() + BTC[0].slice(11), // mixed case
    BTC[2].slice(0, -1) + 'b', BTC[3].slice(0, -1) + 'b',      // base58check broken
    'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',              // testnet
    TRON.slice(0, -1) + 'A', 'T' + TRON.slice(1, 20),
    TON_F.slice(0, -1) + 'A', TON_F.slice(0, 47), '0:83dfd552',
    '0x' + '1'.repeat(63), '0x' + 'g'.repeat(64),
  ];
  for (const a of bad) assert.notEqual(['bitcoin', 'tron', 'ton', 'sui'].includes(N.chainOf(a)), true, a);
  assert.equal(N.isBitcoinAddress(BTC[0].slice(0, -1) + 'x'), false);
  assert.equal(N.isTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6x'), false);
  assert.equal(N.isTonAddress('UQ' + TON_F.slice(2)), false); // changed bytes, CRC no longer matches
  assert.equal(N.isSuiAddress('0x' + 'a'.repeat(40)), false);
  assert.equal(N.chainOf(''), null);
  assert.equal(N.chainOf(null), null);
});

test('manual list: parse rules', () => {
  assert.deepEqual(parseItems('bitcoin:0.5,ethereum:3').items, [{ id: 'bitcoin', amount: 0.5 }, { id: 'ethereum', amount: 3 }]);
  for (const s of ['', 'bitcoin', 'bitcoin:0', 'bitcoin:-1', 'bitcoin:abc', 'bitcoin:1,bitcoin:2', 'bitcoin:1e9', 'a b:1', ':1', 'bitcoin:9999999999999999']) assert.ok(parseItems(s).error, s);
  assert.ok(parseItems(Array.from({ length: 26 }, (_, i) => 'coin' + i + ':1').join(',')).error);
  assert.equal(parseAmount('1.5'), 1.5);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('x'), null);
  assert.equal(btcVbytes(1), 11 + 62 + 68);
  assert.equal(btcVbytes(100000), 11 + 62 + 6800); // capped at 100 inputs
});

// ---- mocked fetch for the chain readers and CoinGecko ----
const jres = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
function fakeFetch(log = []) {
  return async (url, init) => {
    log.push(String(url).replace(/\?.*$/, '') + (init && init.body ? ' ' + init.body : ''));
    const u = String(url);
    if (u.includes('mempool.space/api/address/')) return jres({ chain_stats: { funded_txo_sum: 300000000, spent_txo_sum: 100000000, funded_txo_count: 5, spent_txo_count: 2 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 50000000, funded_txo_count: 0, spent_txo_count: 1 } });
    if (u.includes('mempool.space/api/v1/fees/recommended')) return jres({ halfHourFee: 10 });
    if (u.includes('trongrid.io')) return jres({ data: [{ balance: 2500000, trc20: [{ TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: '5000000' }, { TXother: '99' }] }] });
    if (u.includes('toncenter.com')) return jres({ ok: true, result: '3000000000' });
    if (u.includes('graphql.mainnet.sui.io')) return jres({ data: { address: { balances: { nodes: [{ coinType: { repr: '0x' + '0'.repeat(63) + '2::sui::SUI' }, totalBalance: '4000000000' }, { coinType: { repr: '0x1::x::Y' }, totalBalance: '5' }] } } } });
    if (u.includes('hyperliquid.xyz')) {
      const b = JSON.parse(init.body);
      return jres(b.type === 'spotClearinghouseState' ? { balances: [{ coin: 'USDC', total: '10' }, { coin: 'HYPE', total: '2' }, { coin: 'PURR', total: '9' }] } : { marginSummary: { accountValue: '15.5' } });
    }
    if (u.includes('/coins/markets')) {
      const ids = new URL(u).searchParams.get('ids').split(',');
      const all = { bitcoin: 100000, tron: 0.25, 'the-open-network': 2, sui: 3, hyperliquid: 40, tether: 1.001, 'usd-coin': 0.999, ethereum: 4000 };
      return jres(ids.filter((i) => all[i]).map((i) => ({ id: i, symbol: i.slice(0, 3), name: i, image: 'https://coin-images.coingecko.com/x/' + i + '.png', current_price: all[i], market_cap_rank: 1 })));
    }
    if (u.includes('/search')) return jres({ coins: [{ id: 'hyperliquid', symbol: 'hype', name: 'Hyperliquid', thumb: 'https://coin-images.coingecko.com/t.png', market_cap_rank: 10 }] });
    return jres({}, 404);
  };
}
const mk = (log) => makeNative({ fetch: fakeFetch(log), gapMs: 0, env: { COINGECKO_API_KEY: 'k' } });

test('each chain reader turns the public answer into holdings with image and CoinGecko price', async () => {
  const log = []; const n = mk(log);
  let w = await n.wallet('bitcoin', BTC[0]);
  assert.equal(w.holdings[0].mint, 'bitcoin'); assert.equal(w.holdings[0].amount, 1.5); assert.equal(w.holdings[0].shown, 150000);
  assert.equal(w.meta.utxos, 2); assert.ok(w.holdings[0].image);
  w = await n.wallet('tron', TRON);
  assert.deepEqual(w.holdings.map((h) => [h.symbol, h.kind, h.shown]).sort(), [['TET', 'cash', 5], ['TRO', 'coin', 0.625]]); // USDT at $1, 1 other token counted
  assert.equal(w.counts.unpriced, 1);
  w = await n.wallet('ton', TON_F); assert.equal(w.holdings[0].amount, 3);
  w = await n.wallet('sui', SUI); assert.equal(w.holdings[0].amount, 4); assert.equal(w.counts.unpriced, 1);
  w = await n.wallet('hyperliquid', EVM);
  assert.deepEqual(w.holdings.map((h) => [h.mint, h.amount]).sort(), [['hyperliquid', 2], ['usd-coin', 25.5]]); // spot USDC + perps account value
  assert.equal(w.holdings.find((h) => h.mint === 'usd-coin').kind, 'cash');
  assert.ok(log.every((l) => !/key/i.test(l)));
});

test('network fee per chain states its source', async () => {
  const n = mk();
  const b = await n.fee('bitcoin', { price: 100000, vbytes: 200 });
  assert.equal(b.transferUsd, 10 * 200 / 1e8 * 100000);
  assert.equal((await n.fee('tron', { price: 0.25 })).transferUsd, 0.35 * 0.25);
  assert.equal((await n.fee('ton', { price: 2 })).transferUsd, 0.02);
  assert.ok(Math.abs((await n.fee('sui', { price: 3 })).transferUsd - 0.009) < 1e-12);
  assert.equal((await n.fee('hyperliquid', { price: 40 })).transferUsd, 0);
  assert.equal(await n.fee('manual', { price: 1 }), null);
  assert.equal(await n.fee('bitcoin', { price: 0 }), null);
});

const tk = (name, depth) => ({ coin_id: 'bitcoin', base: 'BTC', target: 'USDT', market: { name, identifier: name.toLowerCase() }, bid_ask_spread_percentage: 0.01, cost_to_move_down_usd: depth, converted_last: { usd: 100000 }, converted_volume: { usd: 5e7 }, trust_score: 'green', is_stale: false, is_anomaly: false });
function handlers(venues = pickVenues([tk('A', 2e6), tk('B', 3e6), tk('C', 1e6)], { refPrice: 100000, coinId: 'bitcoin' })) {
  const cex = { venues: async () => venues };
  return makeHandlers({ gt: { get: async () => ({ __notFound: true }), hasKey: true }, native: mk(), cex, now: () => 1e12 });
}

test('wallet endpoint: bitcoin, tron, ton, sui and a bad address', async () => {
  const h = handlers();
  let r = await h.wallet(BTC[1], 'a'); assert.equal(r.status, 200); assert.equal(r.body.chain, 'bitcoin');
  assert.equal(r.body.holdings[0].utxos, 2); assert.equal(r.body.holdings[0].feeVbytes, 11 + 62 + 2 * 68); // taproot input counted as 68 vB
  assert.equal(r.body.holdings[0].network, 'bitcoin'); assert.ok(r.body.holdings[0].image);
  for (const [a, c] of [[TRON, 'tron'], [TON_F, 'ton'], [SUI, 'sui']]) { r = await h.wallet(a, 'a'); assert.equal(r.status, 200); assert.equal(r.body.chain, c); assert.ok(r.body.holdings.length); assert.ok(r.body.holdings.every((x) => x.network === c && 'image' in x)); }
  r = await h.wallet(flip(BTC[0]), 'a'); assert.equal(r.status, 400); assert.match(r.body.error, /Not a wallet address/);
});

test('token endpoint on exchange-only networks: real below shown, fee from the chain, plan, cash, bad input', async () => {
  const h = handlers();
  const r = await h.token('bitcoin', '', '', 'a', 'bitcoin', { amount: '2', vbytes: '141' });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.shown, 200000);
  assert.ok(r.body.real < r.body.shown && r.body.real > 190000);
  assert.ok(Math.abs(r.body.networkFee.transferUsd - 10 * 141 / 1e8 * 100000) < 1e-9);
  assert.ok(r.body.plan['5'].days >= 1); assert.equal(r.body.cex.venues, 3);
  const cash = await h.token('tether', '', '', 'a', 'tron', { amount: '5' });
  assert.equal(cash.body.kind, 'cash'); assert.equal(cash.body.real, 5);
  for (const [m, net, o] of [['tron', 'bitcoin', { amount: '1' }], ['bitcoin', 'bitcoin', { amount: '0' }], ['bitcoin', 'bitcoin', {}], ['../x', 'manual', { amount: '1' }], ['bitcoin', 'bitcoin', { amount: '-3' }]]) {
    assert.equal((await h.token(m, '', '', 'a', net, o)).status, 400, m + net);
  }
  const man = await h.token('ethereum', '', '', 'a', 'manual', { amount: '3' }); assert.equal(man.body.networkFee, null); assert.equal(man.body.ok, true);
});

test('no exchange order book: ok false with No data, never a made-up number', async () => {
  const h = handlers([]);
  const r = await h.token('bitcoin', '', '', 'a', 'bitcoin', { amount: '1' });
  assert.equal(r.status, 200); assert.equal(r.body.ok, false); assert.match(r.body.reason, /No data/);
});

test('search and manual endpoints', async () => {
  const h = handlers();
  let r = await h.search('hyper', 'a'); assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.body.coins[0]).sort(), ['id', 'name', 'rank', 'symbol', 'thumb']);
  assert.equal((await h.search('', 'a')).status, 400);
  r = await h.manual('bitcoin:0.5,ethereum:3,tether:100', 'a');
  assert.equal(r.status, 200); assert.equal(r.body.chain, 'manual');
  assert.deepEqual(r.body.holdings.map((x) => [x.mint, x.network, x.kind, Math.round(x.shown)]), [['ethereum', 'manual', 'coin', 12000], ['bitcoin', 'manual', 'coin', 50000], ['tether', 'manual', 'cash', 100]].sort((a, b) => b[3] - a[3]));
  assert.ok(r.body.holdings.every((x) => x.image && x.amount > 0 && x.price > 0));
  assert.equal((await h.manual('bitcoin:0', 'a')).status, 400);
  r = await h.manual('bitcoin:1,nosuchcoin:2', 'a'); assert.equal(r.status, 400); assert.match(r.body.error, /nosuchcoin/);
});

test('EVM address also reads Hyperliquid in parallel; a Hyperliquid failure is silent', async () => {
  const evm = { status: 200, body: { address: EVM, chain: 'evm', holdings: [{ shown: 5, network: 'eth', mint: 'x' }], counts: { accounts: 1, coins: 1, priced: 1, unpriced: 0, notChecked: 0, lookedAt: 1 } } };
  const gt = { get: async () => ({ data: { attributes: { total_holdings: 1, balances: [{ network: 'eth', symbol: 'ZZZ', name: 'Z', address: '0x' + '1'.repeat(40), decimals: 18, balance: 5, balance_raw: '5', price_usd: 1, value_usd: 5, token_type: 'erc20' }] } } }), hasKey: true };
  const ok = makeHandlers({ gt, native: mk(), cex: null, fees: null, now: () => 1e12 });
  const r = await ok.wallet(EVM, 'a'); assert.equal(r.status, 200);
  assert.ok(r.body.holdings.some((x) => x.network === 'hyperliquid') && r.body.holdings.some((x) => x.network === 'eth'));
  const broken = makeHandlers({ gt, native: makeNative({ fetch: async () => { throw new Error('down'); }, gapMs: 0, env: {} }), cex: null, fees: null, now: () => 1e12 });
  const r2 = await broken.wallet(EVM, 'b'); assert.equal(r2.status, 200); assert.ok(r2.body.holdings.every((x) => x.network === 'eth'));
  void evm;
});
