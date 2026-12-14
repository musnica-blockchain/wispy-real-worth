'use strict';
// The two HTTP endpoints as plain functions, so they run on Vercel (api/*.js), in the dev server and in tests.
//   wallet(address)            -> what the wallet holds, with CoinGecko prices (fast; the table skeleton)
//   token(mint, raw, decimals) -> the real-worth estimate for one holding + the live Jupiter proof
const { makeClient } = require('./gecko');
const { makeRpc, SOL_MINT } = require('./solana');
const { makeJupiter } = require('./jupiter');
const { collectToken } = require('./collect');
const { analyse, errorPct } = require('./exit');
const { STABLES } = require('./estimate');
const { walletPnl } = require('./pnl');
const { makeCex, coinIdFor } = require('./cex');
const { makeFees } = require('./fees');
const {
  chainOf, isValidNetwork, isSolanaAddress, isEvmAddress, isEvmNetwork,
  isEvmStable, isNativeAddress, isNativeToken, wrappedAddress, normAddr, EVM_NETWORKS_QUERY, NATIVE_SENTINEL,
} = require('./networks');

const CREDIT = 'Data by CoinGecko API';
const MAX_MINTS = 150;   // priced per wallet (5 CoinGecko calls of 30)
const MAX_CHECKED = 12;  // coins that get a full estimate per wallet
const MIN_CHECK_USD = 1; // smaller bags are only counted
const INFO_TTL = 120000; // a coin's price read by the wallet look-up is reused for 2 minutes (saves one CoinGecko call per coin)
const toNum = (x) => { const n = +x; return Number.isFinite(n) ? n : 0; };
// CoinGecko's on-chain USDC price is about 0.9975 (an average over thin pools). Cash is paid out 1:1, and Jupiter's quotes are in USDC,
// so the four big dollar coins are valued at $1.00 while they hold their peg (within 1%).
const pegged = (mint, price) => (STABLES.has(mint) && Math.abs(price - 1) < 0.01 ? 1 : price);
const addRaw = (a, b) => (/^\d+$/.test(a) && /^\d+$/.test(b) ? (BigInt(a) + BigInt(b)).toString() : b);

function makeHandlers(deps = {}) {
  const gt = deps.gt || makeClient();
  const rpc = deps.rpc || makeRpc();
  const jup = deps.jup || makeJupiter();
  const now = deps.now || (() => Date.now());
  // Exchange order books and network fees are live look-ups. With a hand-made gt (tests) they stay off unless injected, so nothing calls out by accident.
  const cex = deps.cex !== undefined ? deps.cex : (deps.gt ? null : makeCex({ gt }));
  const fees = deps.fees !== undefined ? deps.fees : (deps.gt ? null : makeFees({ gt }));
  const hits = new Map();
  const wallets = new Map(); const tokens = new Map(); // short caches that also share in-flight work
  const infos = new Map(); // `${network}:${mint}` -> { t, a }: CoinGecko token data from the wallet look-up, reused by the coin check

  function limited(bucket, ip, limit) {
    const t = now(); const k = bucket + ip;
    const arr = (hits.get(k) || []).filter((x) => t - x < 60000);
    arr.push(t); hits.set(k, arr);
    if (hits.size > 5000) hits.clear();
    return arr.length > limit;
  }
  function remember(map, key, p, ttl) {
    map.set(key, { t: now(), p, ttl });
    if (map.size > 200) map.delete(map.keys().next().value);
  }
  const fresh = (map, key) => { const h = map.get(key); return h && now() - h.t < h.ttl ? h.p : null; };
  const busy = (e) => /rate limit/i.test(e.message || '') || e.status === 429;
  const saveInfo = (key, a) => {
    infos.set(key, { t: now(), a });
    if (infos.size > 2000) infos.delete(infos.keys().next().value);
  };

  // Exchange venues for one coin: { venues, down } (down = the look-up failed, so the answer says "No data" instead of pretending there is no listing).
  async function exchangeData(net, addr, tokenAttr, price) {
    if (!cex) return { venues: [], down: false };
    const id = coinIdFor(net, addr, tokenAttr && tokenAttr.coingecko_coin_id);
    if (!id) return { venues: [], down: false };
    try { return { venues: await cex.venues(id, price), down: false }; } catch (e) { return { venues: [], down: true }; }
  }
  // Network fee for one sale: an object, false (asked but no data) or null (fees switched off).
  async function networkFees(net, addr) {
    if (!fees) return null;
    try { return (await fees.quote(net, { native: isNativeToken(addr, net) })) || false; } catch (e) { return false; }
  }

  async function evmWallet(address) {
    if (gt.isPublic || gt.isDemo || gt.hasKey === false) {
      return { status: 401, body: { error: 'EVM needs the CoinGecko Analyst key' } };
    }
    let res;
    try {
      res = await gt.get('/wallets/' + address + '/balances?networks=' + EVM_NETWORKS_QUERY);
    } catch (e) {
      if (e.status === 400 || e.status === 401 || e.status === 403) {
        return { status: e.status, body: { error: 'EVM needs the CoinGecko Analyst key' } };
      }
      return { status: busy(e) ? 429 : 502, body: { error: busy(e) ? 'CoinGecko is busy right now. Try again in a minute.' : 'Could not reach the price data. Try again in a minute.' } };
    }
    const attrs = res && !res.__notFound && res.data && res.data.attributes;
    const list = (attrs && Array.isArray(attrs.balances)) ? attrs.balances : [];
    const totalHoldings = Math.max(toNum(attrs && attrs.total_holdings), list.length);
    if (!list.length) {
      return { status: 200, body: { address, chain: 'evm', holdings: [], counts: { accounts: totalHoldings, coins: totalHoldings, priced: 0, unpriced: totalHoldings, notChecked: 0, lookedAt: 0, reservedSol: 0, pnl: false }, credit: CREDIT, fetchedAt: new Date(now()).toISOString(), empty: true } };
    }
    const minUsd = list.some((b) => b && toNum(b.value_usd) >= MIN_CHECK_USD) ? MIN_CHECK_USD : 0;
    const byKey = new Map();
    for (const b of list) {
      if (!b || !isEvmNetwork(b.network)) continue;
      const rawPrice = b.price_usd != null ? toNum(b.price_usd) : 0;
      const rawVal = b.value_usd != null ? toNum(b.value_usd) : null;
      const decimals = Number.isInteger(b.decimals) ? b.decimals : toNum(b.decimals);
      const raw = String(b.balance_raw || '0');
      const amount = b.balance != null ? toNum(b.balance) : (Number(raw) / 10 ** decimals);
      if (!(rawPrice > 0) || rawVal == null || !(amount > 0)) continue;
      if (amount * rawPrice < minUsd) continue; // dust is hidden, unless the whole wallet is dust
      const cash = isEvmStable(b.symbol, rawPrice);
      const price = cash && Math.abs(rawPrice - 1) < 0.01 ? 1 : rawPrice;
      const shown = amount * price;
      const isNative = b.token_type === 'native' || isNativeAddress(b.address);
      const mint = isNative ? wrappedAddress(NATIVE_SENTINEL, b.network) : normAddr(b.address, b.network);
      const reserve = toNum(b.total_reserve_in_usd);
      const volume24 = toNum(b.volume_24h_usd || (b.volume_usd && b.volume_usd.h24));
      const kind = cash ? 'cash' : 'coin';
      const k = b.network + ':' + mint;
      const prev = byKey.get(k);
      if (prev) {
        prev.raw = addRaw(prev.raw, raw);
        prev.amount += amount;
        prev.shown += shown;
        prev.reserve = Math.max(prev.reserve, reserve);
        prev.volume24 = Math.max(prev.volume24, volume24);
        if (isNative) { prev.symbol = b.symbol; prev.name = b.name; prev._native = true; }
      } else {
        byKey.set(k, {
          mint, network: b.network, symbol: b.symbol, name: b.name, image: b.image_url || null,
          decimals, raw, amount, price, shown, reserve, volume24, kind, _native: isNative, _rawPrice: rawPrice, _coinId: b.coingecko_coin_id || null,
        });
      }
    }
    const rows = [...byKey.values()];
    for (const r of rows) {
      saveInfo(r.network + ':' + r.mint, {
        address: r.mint, symbol: r.symbol, name: r.name, image_url: r.image,
        decimals: r.decimals, price_usd: String(r._rawPrice), total_reserve_in_usd: String(r.reserve), coingecko_coin_id: r._coinId,
      });
    }
    rows.sort((a, b) => b.shown - a.shown);
    const pnl = await walletPnl(gt, address);
    if (pnl) {
      for (const r of rows) {
        const s = pnl.get(r.network + ':' + r.mint) || (r._native ? pnl.get(r.network + ':' + NATIVE_SENTINEL) : null);
        if (s && s.avgBuyUsd > 0) r.pnl = { ...s, costUsd: s.avgBuyUsd * r.amount };
      }
    }
    let checked = 0;
    for (const r of rows) {
      r.check = r.kind === 'coin' && r.shown >= MIN_CHECK_USD && checked < MAX_CHECKED;
      if (r.check) checked++;
      delete r._native;
      delete r._rawPrice;
      delete r._coinId;
    }
    const counts = {
      accounts: totalHoldings, coins: totalHoldings, priced: rows.length,
      unpriced: Math.max(0, totalHoldings - rows.length),
      notChecked: rows.filter((r) => r.kind === 'coin' && !r.check).length,
      lookedAt: list.length, reservedSol: 0, pnl: !!pnl,
    };
    return { status: 200, body: { address, chain: 'evm', holdings: rows, counts, credit: CREDIT, fetchedAt: new Date(now()).toISOString() } };
  }

  async function wallet(address, ip = 'x') {
    const chain = chainOf(address);
    if (!chain) return { status: 400, body: { error: 'Not a wallet address' } };
    const cacheKey = chain === 'evm' ? address.toLowerCase() : address;
    const hit = fresh(wallets, cacheKey); if (hit) return hit;
    if (limited('w', ip, deps.walletsPerMinute || 8)) return { status: 429, body: { error: 'Too many lookups from one place. Wait a minute and try again.' } };
    const p = chain === 'evm' ? evmWallet(address) : (async () => {
      let bal;
      try { bal = await rpc.balances(address); } catch (e) {
        if (e.code === -32602) return { status: 400, body: { error: 'Not a wallet address' } };
        return { status: 502, body: { error: 'Could not read that wallet from Solana right now (' + String(e.message).replace(/^Solana RPC:? ?/, '') + '). Try again in a minute.' } };
      }
      if (!bal.tokens.length) return { status: 200, body: { address, chain: 'solana', holdings: [], counts: { accounts: bal.accounts, coins: 0, priced: 0, unpriced: 0 }, credit: CREDIT, fetchedAt: new Date(now()).toISOString(), empty: true } };
      const priority = (m) => (m === SOL_MINT || STABLES.has(m) ? 1 : 0);
      const sorted = bal.tokens.slice().sort((a, b) => {
        const dp = priority(b.mint) - priority(a.mint);
        if (dp) return dp;
        const da = BigInt(a.raw), db = BigInt(b.raw);
        return db > da ? 1 : db < da ? -1 : 0;
      });
      const asked = sorted.slice(0, MAX_MINTS);
      const info = new Map();
      try {
        for (let i = 0; i < asked.length; i += 30) {
          const r = await gt.get('/networks/solana/tokens/multi/' + asked.slice(i, i + 30).map((t) => t.mint).join(','));
          for (const d of (r.data) || []) { info.set(d.attributes.address, d.attributes); saveInfo('solana:' + d.attributes.address, d.attributes); }
        }
      } catch (e) {
        if (!info.size) return { status: busy(e) ? 429 : 502, body: { error: busy(e) ? 'CoinGecko is busy right now. Try again in a minute.' : 'Could not reach the price data. Try again in a minute.' } };
      }
      const rows = [];
      for (const t of asked) {
        const a = info.get(t.mint);
        const price = a ? pegged(t.mint, toNum(a.price_usd)) : 0;
        if (!(price > 0)) continue;
        const amount = Number(t.raw) / 10 ** t.decimals;
        const shown = amount * price;
        const reserve = toNum(a.total_reserve_in_usd);
        const kind = STABLES.has(t.mint) ? 'cash' : 'coin';
        rows.push({ mint: t.mint, network: 'solana', symbol: a.symbol, name: a.name, image: a.image_url || null, decimals: t.decimals, raw: t.raw, amount, price, shown, reserve, volume24: toNum(a.volume_usd && a.volume_usd.h24), kind,
          rank: kind === 'cash' ? shown : Math.min(shown, reserve || shown) });
      }
      rows.sort((a, b) => b.rank - a.rank);
      const pnl = await walletPnl(gt, address);
      if (pnl) for (const r of rows) { const s = pnl.get(r.mint); if (s && s.avgBuyUsd > 0) r.pnl = { ...s, costUsd: s.avgBuyUsd * r.amount }; }
      let checked = 0;
      for (const r of rows) { r.check = r.kind === 'coin' && r.shown >= MIN_CHECK_USD && checked < MAX_CHECKED; if (r.check) checked++; delete r.rank; }
      const counts = { accounts: bal.accounts, coins: bal.tokens.length, priced: rows.length, unpriced: bal.tokens.length - rows.length, notChecked: rows.filter((r) => r.kind === 'coin' && !r.check).length, lookedAt: asked.length, reservedSol: Number(bal.reservedLamports || 0) / 1e9, pnl: !!pnl };
      return { status: 200, body: { address, chain: 'solana', holdings: rows, counts, credit: CREDIT, fetchedAt: new Date(now()).toISOString() } };
    })();
    remember(wallets, cacheKey, p, 60000);
    const out = await p; if (out.status !== 200) wallets.delete(cacheKey);
    return out;
  }

  async function token(mint, raw, decimals, ip = 'x', network = 'solana') {
    const net = network || 'solana';
    if (!isValidNetwork(net)) return { status: 400, body: { error: 'Unsupported network.' } };
    const dec = Number(decimals);
    const validMint = net === 'solana' ? isSolanaAddress(mint) : isEvmAddress(mint);
    if (!validMint || !/^[1-9]\d{0,39}$/.test(String(raw)) || !Number.isInteger(dec) || dec < 0 || dec > 18) return { status: 400, body: { error: 'Bad request.' } };
    const normMint = normAddr(mint, net);
    const poolMint = wrappedAddress(mint, net);
    const key = net + ':' + normMint + ':' + raw + ':' + dec;
    const hit = fresh(tokens, key); if (hit) return hit;
    if (limited('t', ip, deps.tokensPerMinute || 90)) return { status: 429, body: { error: 'Too many lookups from one place. Wait a minute and try again.' } };
    const p = (async () => {
      try {
        const asOf = new Date(now()).toISOString();
        const known = infos.get(net + ':' + poolMint);
        const cachedToken = known && now() - known.t < INFO_TTL ? known.a : null;
        if (net !== 'solana') {
          let tokenAttr = cachedToken;
          if (!tokenAttr) {
            const tk = await gt.get('/networks/' + net + '/tokens/' + poolMint);
            if (!tk.__notFound && tk.data) tokenAttr = tk.data.attributes;
          }
          if (!tokenAttr) return { status: 200, body: { mint: normMint, network: net, ok: false, reason: 'CoinGecko has no on-chain data for this coin.', proof: { status: 'none' }, asOf, credit: CREDIT } };
          const price = toNum(tokenAttr.price_usd);
          const cash = isEvmStable(tokenAttr.symbol, price);
          const amount = Number(raw) / 10 ** dec;
          const shownPrice = cash && Math.abs(price - 1) < 0.01 ? 1 : price;
          const base = { mint: normMint, network: net, symbol: tokenAttr.symbol, name: tokenAttr.name, image: tokenAttr.image_url || null, decimals: dec, amount, price: shownPrice, asOf, credit: CREDIT };
          if (!(price > 0)) return { status: 200, body: { ...base, ok: false, reason: 'CoinGecko has no price for this coin.', proof: { status: 'none' } } };
          if (cash) return { status: 200, body: { ...base, ok: true, kind: 'cash', shown: amount * base.price, real: amount * base.price, haircutPct: 0, feesPct: 0, impactPct: 0, flags: [], plan: {}, split: [], pools: 0, proof: { status: 'none' } } };
          const c = await collectToken(poolMint, { gt, network: net, raw, withQuote: false, withPools: true, token: tokenAttr, now });
          if (c.errors.pools) { const e = new Error(c.errors.pools); e.status = c.errors.poolsStatus; throw e; }
          const [ex, nf] = await Promise.all([exchangeData(net, poolMint, tokenAttr, price), networkFees(net, poolMint)]);
          const a = analyse({ addr: poolMint, amount, price, pools: c.pools, trades: c.trades, ohlcv: c.ohlcv, tokenReserve: toNum(c.token.total_reserve_in_usd), network: net, cexVenues: ex.venues, cexDown: ex.down, fees: nf });
          return { status: 200, body: { ...base, kind: 'coin', ...a, proof: { status: 'none' } } };
        }
        const cash = STABLES.has(mint);
        const c = await collectToken(mint, { gt, jup, raw, network: 'solana', withQuote: !cash, withPools: !cash, token: cachedToken, now });
        if (!c.token) return { status: 200, body: { mint, network: 'solana', ok: false, reason: 'CoinGecko has no on-chain data for this coin.', proof: proofOf(null, c.quote), asOf, credit: CREDIT } };
        const price = toNum(c.token.price_usd);
        const amount = Number(raw) / 10 ** dec;
        const base = { mint, network: 'solana', symbol: c.token.symbol, name: c.token.name, image: c.token.image_url || null, decimals: dec, amount, price: pegged(mint, price), asOf, credit: CREDIT };
        if (!(price > 0)) return { status: 200, body: { ...base, ok: false, reason: 'CoinGecko has no price for this coin.', proof: proofOf(null, c.quote) } };
        if (cash) return { status: 200, body: { ...base, ok: true, kind: 'cash', shown: amount * base.price, real: amount * base.price, haircutPct: 0, feesPct: 0, impactPct: 0, flags: [], plan: {}, split: [], pools: 0, proof: null } };
        if (c.errors.pools) { const e = new Error(c.errors.pools); e.status = c.errors.poolsStatus; throw e; }
        const [ex, nf] = await Promise.all([exchangeData('solana', mint, c.token, price), networkFees('solana', mint)]);
        const a = analyse({ addr: mint, amount, price, pools: c.pools, trades: c.trades, ohlcv: c.ohlcv, tokenReserve: toNum(c.token.total_reserve_in_usd), network: 'solana', cexVenues: ex.venues, cexDown: ex.down, fees: nf });
        // Jupiter quotes the on-chain route only, so the proof compares it with our on-chain estimate of the same sale (no exchanges, no network fee).
        return { status: 200, body: { ...base, kind: 'coin', ...a, proof: proofOf(a.ok ? a.onchainUsd : null, c.quote) } };
      } catch (e) {
        return { status: busy(e) ? 429 : 502, body: { error: busy(e) ? 'CoinGecko is busy right now. Try again in a minute.' : 'Could not reach the data source. Try again in a minute.' } };
      }
    })();
    remember(tokens, key, p, 45000);
    const out = await p; if (out.status !== 200) tokens.delete(key);
    return out;
  }

  // Proof panel entry: Jupiter's live quote for the same sale and our miss against it.
  function proofOf(est, q) {
    if (!q) return { status: 'unavailable' };
    if (q.error) return { status: q.error, source: 'jupiter' };
    return { status: 'ok', source: 'jupiter', jupiterUsd: q.outUsd, errPct: est != null ? errorPct(est, q.outUsd) : null, route: q.route, quotedAt: new Date(q.at).toISOString() };
  }

  return { wallet, token };
}

module.exports = { makeHandlers, CREDIT, MAX_CHECKED };
