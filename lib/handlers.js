'use strict';
// The two HTTP endpoints as plain functions, so they run on Vercel (api/*.js), in the dev server and in tests.
//   wallet(address)            -> what the wallet holds, with CoinGecko prices (fast; the table skeleton)
//   token(mint, raw, decimals) -> the real-worth estimate for one holding + the live Jupiter proof
const { makeClient } = require('./gecko');
const { makeRpc, SOL_MINT } = require('./solana');
const { makeJupiter } = require('./jupiter');
const { collectToken, isAddress } = require('./collect');
const { analyse, errorPct } = require('./exit');
const { STABLES } = require('./estimate');
const { walletPnl } = require('./pnl');

const CREDIT = 'Data by CoinGecko API';
const MAX_MINTS = 150;   // priced per wallet (5 CoinGecko calls of 30)
const MAX_CHECKED = 12;  // coins that get a full estimate per wallet
const MIN_CHECK_USD = 1; // smaller bags are only counted
const INFO_TTL = 120000; // a coin's price read by the wallet look-up is reused for 2 minutes (saves one CoinGecko call per coin)
const toNum = (x) => { const n = +x; return Number.isFinite(n) ? n : 0; };
// CoinGecko's on-chain USDC price is about 0.9975 (an average over thin pools). Cash is paid out 1:1, and Jupiter's quotes are in USDC,
// so the four big dollar coins are valued at $1.00 while they hold their peg (within 1%).
const pegged = (mint, price) => (STABLES.has(mint) && Math.abs(price - 1) < 0.01 ? 1 : price);

function makeHandlers(deps = {}) {
  const gt = deps.gt || makeClient();
  const rpc = deps.rpc || makeRpc();
  const jup = deps.jup || makeJupiter();
  const now = deps.now || (() => Date.now());
  const hits = new Map();
  const wallets = new Map(); const tokens = new Map(); // short caches that also share in-flight work
  const infos = new Map(); // mint -> { t, a }: CoinGecko token data from the wallet look-up, reused by the coin check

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

  async function wallet(address, ip = 'x') {
    if (!isAddress(address)) return { status: 400, body: { error: 'Paste a Solana wallet address (32 to 44 letters and numbers).' } };
    const hit = fresh(wallets, address); if (hit) return hit;
    if (limited('w', ip, deps.walletsPerMinute || 8)) return { status: 429, body: { error: 'Too many lookups from one place. Wait a minute and try again.' } };
    const p = (async () => {
      let bal;
      try { bal = await rpc.balances(address); } catch (e) {
        if (e.code === -32602) return { status: 400, body: { error: 'That is not a valid Solana wallet address.' } };
        return { status: 502, body: { error: 'Could not read that wallet from Solana right now (' + String(e.message).replace(/^Solana RPC:? ?/, '') + '). Try again in a minute.' } };
      }
      if (!bal.tokens.length) return { status: 200, body: { address, holdings: [], counts: { accounts: bal.accounts, coins: 0, priced: 0, unpriced: 0 }, credit: CREDIT, fetchedAt: new Date(now()).toISOString(), empty: true } };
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
          for (const d of (r.data) || []) { info.set(d.attributes.address, d.attributes); infos.set(d.attributes.address, { t: now(), a: d.attributes }); }
          if (infos.size > 2000) infos.delete(infos.keys().next().value);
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
        rows.push({ mint: t.mint, symbol: a.symbol, name: a.name, image: a.image_url || null, decimals: t.decimals, raw: t.raw, amount, price, shown, reserve, volume24: toNum(a.volume_usd && a.volume_usd.h24), kind,
          rank: kind === 'cash' ? shown : Math.min(shown, reserve || shown) });
      }
      rows.sort((a, b) => b.rank - a.rank);
      const pnl = await walletPnl(gt, address);
      if (pnl) for (const r of rows) { const s = pnl.get(r.mint); if (s && s.avgBuyUsd > 0) r.pnl = { ...s, costUsd: s.avgBuyUsd * r.amount }; }
      let checked = 0;
      for (const r of rows) { r.check = r.kind === 'coin' && r.shown >= MIN_CHECK_USD && checked < MAX_CHECKED; if (r.check) checked++; delete r.rank; }
      const counts = { accounts: bal.accounts, coins: bal.tokens.length, priced: rows.length, unpriced: bal.tokens.length - rows.length, notChecked: rows.filter((r) => r.kind === 'coin' && !r.check).length, lookedAt: asked.length, reservedSol: Number(bal.reservedLamports || 0) / 1e9, pnl: !!pnl };
      return { status: 200, body: { address, holdings: rows, counts, credit: CREDIT, fetchedAt: new Date(now()).toISOString() } };
    })();
    remember(wallets, address, p, 60000);
    const out = await p; if (out.status !== 200) wallets.delete(address);
    return out;
  }

  async function token(mint, raw, decimals, ip = 'x') {
    const dec = Number(decimals);
    if (!isAddress(mint) || !/^[1-9]\d{0,29}$/.test(String(raw)) || !Number.isInteger(dec) || dec < 0 || dec > 18) return { status: 400, body: { error: 'Bad request.' } };
    const key = mint + ':' + raw + ':' + dec;
    const hit = fresh(tokens, key); if (hit) return hit;
    if (limited('t', ip, deps.tokensPerMinute || 90)) return { status: 429, body: { error: 'Too many lookups from one place. Wait a minute and try again.' } };
    const p = (async () => {
      try {
        const cash = STABLES.has(mint);
        const known = infos.get(mint);
        const c = await collectToken(mint, { gt, jup, raw, withQuote: !cash, withPools: !cash, token: known && now() - known.t < INFO_TTL ? known.a : null });
        const asOf = new Date(now()).toISOString();
        if (!c.token) return { status: 200, body: { mint, ok: false, reason: 'CoinGecko has no on-chain data for this coin.', proof: proofOf(null, c.quote), asOf, credit: CREDIT } };
        const price = toNum(c.token.price_usd);
        const amount = Number(raw) / 10 ** dec;
        const base = { mint, symbol: c.token.symbol, name: c.token.name, image: c.token.image_url || null, decimals: dec, amount, price: pegged(mint, price), asOf, credit: CREDIT };
        if (!(price > 0)) return { status: 200, body: { ...base, ok: false, reason: 'CoinGecko has no price for this coin.', proof: proofOf(null, c.quote) } };
        if (cash) return { status: 200, body: { ...base, ok: true, kind: 'cash', shown: amount * base.price, real: amount * base.price, haircutPct: 0, feesPct: 0, impactPct: 0, flags: [], plan: {}, split: [], pools: 0, proof: null } };
        if (c.errors.pools) { const e = new Error(c.errors.pools); e.status = c.errors.poolsStatus; throw e; }
        const a = analyse({ addr: mint, amount, price, pools: c.pools, trades: c.trades, ohlcv: c.ohlcv, tokenReserve: toNum(c.token.total_reserve_in_usd) });
        return { status: 200, body: { ...base, kind: 'coin', ...a, proof: proofOf(a.ok ? a.real : null, c.quote) } };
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
    if (q.error) return { status: q.error };
    return { status: 'ok', jupiterUsd: q.outUsd, errPct: est != null ? errorPct(est, q.outUsd) : null, route: q.route, quotedAt: new Date(q.at).toISOString() };
  }

  return { wallet, token };
}

module.exports = { makeHandlers, CREDIT, MAX_CHECKED };
