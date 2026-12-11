'use strict';
// Gathers what the estimate needs for ONE coin, in the order that keeps the price and the live quote close in time:
// coin + pools from CoinGecko, then the Jupiter quote for the same sale, then the recent trades of the top pools.
const { ADDRESS } = require('./solana');
const { poolKind, MAJOR_QUOTES, SOL, STABLES } = require('./estimate');

const pick = (d) => ({ dex: d.relationships.dex.data.id, quote: d.relationships.quote_token.data.id.replace('solana_', ''), base: d.relationships.base_token.data.id.replace('solana_', ''), ...d.attributes });

// Trades are only needed for the biggest pool (fee) and for concentrated-liquidity pools in the top 3 (depth fit).
// On the 135 saved sales this gives the same accuracy as fetching all top 3 and saves about one call in three.
const wantsTrades = (p, i) => i === 0 || (i < 3 && ['clmm', 'dlmm'].includes(poolKind(p.dex)));

// Daily USD volume of the last full days (newest candle of the current, unfinished day dropped), from CoinGecko pool OHLCV.
const DAYS = 7;
function dailyVolumes(res, nowMs) {
  const list = res && res.data && res.data.attributes && res.data.attributes.ohlcv_list;
  if (!Array.isArray(list)) return null;
  const todayStart = Math.floor(nowMs / 86400000) * 86400;
  const oldest = todayStart - DAYS * 86400;
  return list.filter((c) => Array.isArray(c) && c[0] >= oldest && c[0] < todayStart && +c[5] >= 0).sort((a, b) => b[0] - a[0]).slice(0, DAYS).map((c) => +c[5]);
}
// Pools whose 7-day history we read: the biggest by 24 h volume against SOL or a stablecoin, until they cover 85% of the volume.
function ohlcvPools(pools, max, mint, refPrice) {
  const vol = (p) => +(p.volume_usd && p.volume_usd.h24) || 0;
  const cand = pools.filter((p) => {
    if (mint) {
      const isBase = p.base === mint;
      const other = isBase ? p.quote : p.base;
      if (p.base !== mint && p.quote !== mint) return false;
      if (!(mint === SOL ? STABLES.has(other) : MAJOR_QUOTES.has(other))) return false;
      if (refPrice > 0) {
        const px = +(isBase ? p.base_token_price_usd : p.quote_token_price_usd);
        if (!(px > 0) || Math.abs(px / refPrice - 1) >= 0.25) return false;
      }
      return true;
    }
    return MAJOR_QUOTES.has(p.base) || MAJOR_QUOTES.has(p.quote);
  }).sort((a, b) => vol(b) - vol(a));
  const total = cand.reduce((s, p) => s + vol(p), 0);
  const pick = []; let got = 0;
  for (const p of cand) { if (pick.length >= max || (total > 0 && got >= 0.85 * total)) break; pick.push(p); got += vol(p); }
  return pick;
}

async function collectToken(mint, { gt, jup, raw, withQuote = true, withPools = true, withOhlcv = true, token = null, now = Date.now }) {
  const out = { token: null, pools: [], trades: {}, ohlcv: {}, quote: null, errors: {} };
  if (token) out.token = token; // already read a moment ago by the wallet look-up (price from the same snapshot)
  else {
    const tk = await gt.get('/networks/solana/tokens/' + mint);
    if (!tk.__notFound && tk.data) out.token = tk.data.attributes;
  }
  if (out.token && withPools) {
    try {
      const pl = await gt.get('/networks/solana/tokens/' + mint + '/pools?page=1');
      out.pools = ((pl.data) || []).map(pick).filter((p) => p.base === mint || p.quote === mint).sort((a, b) => +b.reserve_in_usd - +a.reserve_in_usd);
    } catch (e) { out.errors.pools = e.message; out.errors.poolsStatus = e.status || 502; }
  }
  if (withQuote && jup && raw) out.quote = await jup.quote(mint, raw);
  for (const [i, p] of out.pools.entries()) {
    if (!wantsTrades(p, i)) continue;
    try {
      const t = await gt.get('/networks/solana/pools/' + p.address + '/trades');
      out.trades[p.address] = ((t.data) || []).map((d) => d.attributes);
    } catch (e) { out.errors.trades = e.message; }
  }
  if (withOhlcv) {
    const refPrice = out.token ? +out.token.price_usd || 0 : 0;
    for (const p of ohlcvPools(out.pools, gt.isPublic || gt.isDemo ? 1 : 3, mint, refPrice)) {
      try {
        const v = dailyVolumes(await gt.get('/networks/solana/pools/' + p.address + '/ohlcv/day?aggregate=1&limit=' + (DAYS + 1) + '&currency=usd&include_empty_intervals=true'), now());
        if (v) out.ohlcv[p.address] = v;
      } catch (e) { out.errors.ohlcv = e.message; }
    }
  }
  return out;
}

const isAddress = (a) => typeof a === 'string' && ADDRESS.test(a);
module.exports = { collectToken, isAddress, wantsTrades, dailyVolumes, ohlcvPools };
