'use strict';
// Wallets of coins that sell on exchanges (Bitcoin, Tron, TON, Sui, Hyperliquid) and hand-typed lists ("manual": coins that sit on Coinbase, Binance,
// Revolut X, ICONOMI...). Free keyless public APIs for the balances (calm: one request per second per host), CoinGecko for price, image and search.
//  Sources: Bitcoin  mempool.space /api/address/{a} (chain + mempool funded - spent) and /api/v1/fees/recommended
//           Tron     api.trongrid.io /v1/accounts/{a} (TRX + TRC20 list)
//           TON      toncenter.com /api/v2/getAddressBalance (native TON only)
//           Sui      graphql.mainnet.sui.io (address balances; the old JSON-RPC answers "Method not found" since 2026)
//           Hyperliquid api.hyperliquid.xyz/info spotClearinghouseState + clearinghouseState (perps account value)
const { isNativeNetwork } = require('./networks');

const COIN = { bitcoin: 'bitcoin', tron: 'tron', ton: 'the-open-network', sui: 'sui', hyperliquid: 'hyperliquid' };
const CASH_IDS = new Set(['tether', 'usd-coin']);
const TRC20 = { TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: 'tether', TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8: 'usd-coin' };
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const MAX_MANUAL = 25;
const MAX_AMOUNT = 1e15;

// Network fee of moving ONE position to an exchange (the only on-chain step of selling there). Assumptions, per chain:
//  bitcoin: halfHourFee (sat/vB, mempool.space) x vbytes. vbytes = 11 overhead + 2 outputs x 31 + inputs x 68 (native segwit; 91 for P2SH, 148 for legacy),
//           inputs = the wallet's number of unspent outputs, capped at 100 (a big wallet is moved in several transactions; the cap keeps the figure honest, not exact).
//  tron:    0.35 TRX, a plain TRX transfer burns ~345 bytes of bandwidth at 1000 sun per byte when the account has no free bandwidth left.
//  ton:     0.01 TON, a wallet transfer costs about 0.005-0.01 TON.
//  sui:     0.003 SUI, a plain SUI transfer costs about 0.001-0.003 SUI gas.
//  hyperliquid: 0, selling on Hyperliquid's own order book has no gas.
const FIXED_FEE = { tron: 0.35, ton: 0.01, sui: 0.003, hyperliquid: 0 };
const INPUT_VB = { p2wpkh: 68, p2sh: 91, p2pkh: 148 };
const MAX_INPUTS = 100;
const btcInputVb = (a) => (/^(bc1|BC1)/.test(a) ? 68 : a[0] === '3' ? 91 : 148);
const btcVbytes = (inputs, inputVb = 68) => 11 + 2 * 31 + Math.max(1, Math.min(MAX_INPUTS, Math.floor(inputs) || 1)) * inputVb;

function makeNative(opts = {}) {
  const env = opts.env || process.env;
  const doFetch = opts.fetch || fetch;
  const now = opts.now || Date.now;
  const gapMs = opts.gapMs != null ? opts.gapMs : 1000;
  const key = env.COINGECKO_API_KEY || '';
  const cgBase = (env.COINGECKO_V3_BASE || (key ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3')).replace(/\/$/, '');
  const mem = new Map();
  const hostChain = new Map(); // host -> promise of the last request (one at a time, spaced)

  const cached = (k, ttl, fn) => {
    const h = mem.get(k);
    if (h && now() - h.t < ttl) return h.p;
    const p = fn(); mem.set(k, { t: now(), p }); p.catch(() => mem.delete(k));
    if (mem.size > 300) mem.delete(mem.keys().next().value);
    return p;
  };
  // Public APIs: max 1 request per second per host.
  function paced(url, init) {
    const host = new URL(url).host;
    const prev = hostChain.get(host) || Promise.resolve();
    const run = prev.catch(() => {}).then(async () => {
      const res = await doFetch(url, { ...init, signal: AbortSignal.timeout(12000) });
      if (!res.ok) { const e = new Error(host + ' answered ' + res.status); e.status = res.status; throw e; }
      return res.json();
    });
    hostChain.set(host, run.then(() => (gapMs ? new Promise((r) => setTimeout(r, gapMs)) : null), () => (gapMs ? new Promise((r) => setTimeout(r, gapMs)) : null)));
    return run;
  }
  const post = (url, body) => paced(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const cg = async (path) => {
    const res = await doFetch(cgBase + path, { headers: key ? { accept: 'application/json', 'x-cg-pro-api-key': key } : { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) { const e = new Error('CoinGecko answered ' + res.status); e.status = res.status; throw e; }
    return res.json();
  };

  // CoinGecko prices: Map id -> {id, symbol, name, image, price, rank}
  const markets = (ids) => cached('m:' + ids.slice().sort().join(','), 60000, async () => {
    const out = new Map();
    if (!ids.length) return out;
    const j = await cg('/coins/markets?vs_currency=usd&per_page=250&ids=' + encodeURIComponent(ids.join(',')));
    for (const c of Array.isArray(j) ? j : []) {
      if (c && typeof c.id === 'string' && +c.current_price > 0) out.set(c.id, { id: c.id, symbol: String(c.symbol || '').toUpperCase(), name: c.name || c.id, image: c.image || null, price: +c.current_price, rank: c.market_cap_rank || null });
    }
    return out;
  });
  const search = (q) => cached('s:' + q.toLowerCase(), 300000, async () => {
    const j = await cg('/search?query=' + encodeURIComponent(q));
    return (Array.isArray(j && j.coins) ? j.coins : []).slice(0, 12).map((c) => ({ id: String(c.id), symbol: String(c.symbol || '').toUpperCase(), name: String(c.name || c.id), thumb: c.thumb || c.large || null, rank: c.market_cap_rank || null }));
  });

  // Chain readers -> { items: [{id, amount}], other: number of holdings we did not price, meta }
  const readers = {
    async bitcoin(a) {
      const j = await paced('https://mempool.space/api/address/' + a);
      const c = j.chain_stats || {}; const m = j.mempool_stats || {};
      const sats = (+c.funded_txo_sum || 0) - (+c.spent_txo_sum || 0) + (+m.funded_txo_sum || 0) - (+m.spent_txo_sum || 0);
      const utxos = (+c.funded_txo_count || 0) - (+c.spent_txo_count || 0) + (+m.funded_txo_count || 0) - (+m.spent_txo_count || 0);
      return { items: sats > 0 ? [{ id: 'bitcoin', amount: sats / 1e8 }] : [], other: 0, meta: { utxos: Math.max(1, utxos) } };
    },
    async tron(a) {
      const j = await paced('https://api.trongrid.io/v1/accounts/' + a);
      const acc = Array.isArray(j.data) && j.data[0];
      const items = []; let other = 0;
      if (acc) {
        if (+acc.balance > 0) items.push({ id: 'tron', amount: +acc.balance / 1e6 });
        for (const t of Array.isArray(acc.trc20) ? acc.trc20 : []) {
          for (const [c, v] of Object.entries(t || {})) { const id = TRC20[c]; if (id && +v > 0) items.push({ id, amount: +v / 1e6 }); else if (+v > 0) other++; }
        }
      }
      return { items, other, meta: {} };
    },
    async ton(a) {
      const j = await paced('https://toncenter.com/api/v2/getAddressBalance?address=' + encodeURIComponent(a));
      if (!j || j.ok !== true) throw new Error('TON answered not ok');
      const n = Number(j.result) / 1e9;
      return { items: n > 0 ? [{ id: 'the-open-network', amount: n }] : [], other: 0, meta: {} };
    },
    async sui(a) {
      // Public JSON-RPC was switched off by Mysten (checked 14 Dec 2026), so this reads the public GraphQL endpoint: first 50 coin types of the address.
      const j = await post('https://graphql.mainnet.sui.io/graphql', { query: 'query($a:SuiAddress!){address(address:$a){balances(first:50){nodes{coinType{repr} totalBalance}}}}', variables: { a } });
      const nodes = j && j.data && j.data.address && j.data.address.balances && j.data.address.balances.nodes;
      if (!Array.isArray(nodes)) { if (j && j.data && j.data.address === null) return { items: [], other: 0, meta: {} }; throw new Error('Sui answered no result'); }
      const items = []; let other = 0;
      for (const b of nodes) {
        const v = Number(b.totalBalance); const t = String(b.coinType && b.coinType.repr || '');
        if (!(v > 0)) continue;
        if (/^0x0*2::sui::SUI$/.test(t)) items.push({ id: 'sui', amount: v / 1e9 });
        else if (t === SUI_USDC) items.push({ id: 'usd-coin', amount: v / 1e6 });
        else other++;
      }
      return { items, other, meta: {} };
    },
    async hyperliquid(a) {
      const url = 'https://api.hyperliquid.xyz/info';
      const spot = await post(url, { type: 'spotClearinghouseState', user: a });
      const perps = await post(url, { type: 'clearinghouseState', user: a });
      const items = []; let other = 0; let usdc = 0;
      for (const b of Array.isArray(spot && spot.balances) ? spot.balances : []) {
        const v = +b.total;
        if (!(v > 0)) continue;
        if (b.coin === 'HYPE') items.push({ id: 'hyperliquid', amount: v }); else if (b.coin === 'USDC') usdc += v; else other++;
      }
      const av = +(perps && perps.marginSummary && perps.marginSummary.accountValue);
      if (av > 0) usdc += av; // perps account value = what closing everything leaves in USDC
      if (usdc > 0) items.push({ id: 'usd-coin', amount: usdc });
      return { items, other, meta: {} };
    },
  };
  const read = (net, a) => cached('r:' + net + ':' + a, 30000, () => readers[net](a));

  // Wallet-shaped answer from [{id, amount}] (CoinGecko ids). Unknown/unpriced ids are counted, never guessed.
  async function holdingsOf(items, network) {
    const px = await markets([...new Set(items.map((i) => i.id))]);
    const merged = new Map();
    for (const i of items) merged.set(i.id, (merged.get(i.id) || 0) + i.amount);
    const rows = []; let unpriced = 0;
    for (const [id, amount] of merged) {
      const c = px.get(id);
      if (!c) { unpriced++; continue; }
      const cash = CASH_IDS.has(id) && Math.abs(c.price - 1) <= 0.02;
      const price = cash ? 1 : c.price;
      const shown = amount * price;
      rows.push({ mint: id, network, symbol: c.symbol, name: c.name, image: c.image, decimals: 0, raw: String(amount), amount, price, shown, reserve: 0, volume24: 0, kind: cash ? 'cash' : 'coin', rank: c.rank });
    }
    rows.sort((x, y) => y.shown - x.shown);
    let checked = 0;
    for (const r of rows) { r.check = r.kind === 'coin' && r.shown >= 1 && checked < 12; if (r.check) checked++; }
    return { rows, unpriced };
  }

  async function wallet(net, address) {
    const r = await read(net, address);
    const h = await holdingsOf(r.items, net);
    const unpriced = h.unpriced + r.other;
    return { holdings: h.rows, meta: r.meta, counts: { accounts: r.items.length + r.other, coins: r.items.length + r.other, priced: h.rows.length, unpriced, notChecked: h.rows.filter((x) => x.kind === 'coin' && !x.check).length, lookedAt: r.items.length, reservedSol: 0, pnl: false } };
  }

  // Network fee object for exit.js analyse(): {perTxUsd, approvalUsd, transferUsd, nativeUsd, gasGwei, source}, or null (no data)
  async function fee(net, { price, vbytes = 0 } = {}) {
    if (!(price > 0)) return null;
    if (net === 'bitcoin') {
      const f = await cached('btcfee', 60000, () => paced('https://mempool.space/api/v1/fees/recommended'));
      const rate = +f.halfHourFee;
      if (!(rate > 0)) return null;
      const vb = vbytes >= 100 && vbytes <= 20000 ? Math.round(vbytes) : btcVbytes(1);
      const usd = (rate * vb / 1e8) * price;
      return { perTxUsd: usd, approvalUsd: 0, transferUsd: usd, nativeUsd: price, gasGwei: null, source: 'mempool.space ' + rate + ' sat/vB x ' + vb + ' vB' };
    }
    if (net in FIXED_FEE) { const usd = FIXED_FEE[net] * price; return { perTxUsd: usd, approvalUsd: 0, transferUsd: usd, nativeUsd: price, gasGwei: null, source: net + '-constant' }; }
    return null; // manual: coins sit on an exchange already, no on-chain step
  }

  return { markets, search, read, wallet, holdingsOf, fee, readers };
}

// "bitcoin:0.5,ethereum:3" -> [{id, amount}] or {error}
function parseItems(s) {
  if (typeof s !== 'string' || !s.trim()) return { error: 'Add at least one coin.' };
  const out = []; const seen = new Set();
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length > MAX_MANUAL) return { error: 'At most ' + MAX_MANUAL + ' coins.' };
  for (const p of parts) {
    const m = p.match(/^([a-z0-9][a-z0-9._-]{0,99}):(\d{1,15}(?:\.\d{1,18})?|\.\d{1,18})$/i);
    if (!m) return { error: 'Use coin:amount, for example bitcoin:0.5' };
    const amount = Number(m[2]);
    if (!(amount > 0) || amount > MAX_AMOUNT) return { error: 'Each amount must be more than 0.' };
    const id = m[1].toLowerCase();
    if (seen.has(id)) return { error: 'Each coin only once.' };
    seen.add(id); out.push({ id, amount });
  }
  return { items: out };
}
const parseAmount = (s) => { const m = /^(\d{1,15}(?:\.\d{1,18})?|\.\d{1,18})$/.exec(String(s)); const n = m ? Number(s) : NaN; return n > 0 && n <= MAX_AMOUNT ? n : null; };

module.exports = { makeNative, parseItems, parseAmount, btcVbytes, btcInputVb, COIN, CASH_IDS, FIXED_FEE, MAX_MANUAL, isNativeNetwork };
