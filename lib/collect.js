'use strict';
// Gathers what the estimate needs for ONE coin, in the order that keeps the price and the live quote close in time:
// coin + pools from CoinGecko, then the Jupiter quote for the same sale, then the recent trades of the top pools.
const { isSolanaAddress, isEvmAddress, isNativeAddress, isNativeToken, wrappedAddress, normAddr } = require('./networks');
const { poolKind, MAJOR_QUOTES, SOL, STABLES, isMajorQuote, isStableQuote, parsePoolSymbols, poolQuoteInfo } = require('./estimate');

const stripNet = (id, network) => {
  const pref = network + '_';
  const raw = id.startsWith(pref) ? id.slice(pref.length) : id;
  return normAddr(raw, network);
};
const pick = (d, network = 'solana') => ({
  dex: d.relationships.dex.data.id,
  quote: stripNet(d.relationships.quote_token.data.id, network),
  base: stripNet(d.relationships.base_token.data.id, network),
  ...d.attributes,
  address: normAddr(d.attributes.address, network),
});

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
// Pools whose 7-day history we read: the biggest by 24 h volume against native coin or a stablecoin, until they cover 85% of the volume.
function ohlcvPools(pools, max, mint, refPrice, network = 'solana') {
  const vol = (p) => +(p.volume_usd && p.volume_usd.h24) || 0;
  const tok = mint ? wrappedAddress(mint, network) : null;
  const tokIsNative = tok ? isNativeToken(tok, network) : false;
  const cand = pools.filter((p) => {
    if (network === 'solana') {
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
    }
    const pBase = normAddr(p.base, network);
    const pQuote = normAddr(p.quote, network);
    if (tok) {
      const isBase = pBase === tok || (tokIsNative && isNativeAddress(pBase));
      const isQuote = pQuote === tok || (tokIsNative && isNativeAddress(pQuote));
      if (!isBase && !isQuote) return false;
      const other = isBase ? pQuote : pBase;
      const qInfo = poolQuoteInfo(p, isBase);
      const okOther = tokIsNative
        ? isStableQuote(other, { network, symbol: qInfo.symbol, price: qInfo.price })
        : isMajorQuote(other, { network, symbol: qInfo.symbol, price: qInfo.price });
      if (!okOther) return false;
      if (refPrice > 0) {
        const px = +(isBase ? p.base_token_price_usd : p.quote_token_price_usd);
        if (!(px > 0) || Math.abs(px / refPrice - 1) >= 0.25) return false;
      }
      return true;
    }
    const syms = parsePoolSymbols(p.name);
    return isMajorQuote(pBase, { network, symbol: p.base_symbol || syms.base, price: +p.base_token_price_usd })
      || isMajorQuote(pQuote, { network, symbol: p.quote_symbol || syms.quote, price: +p.quote_token_price_usd });
  }).sort((a, b) => vol(b) - vol(a));
  const total = cand.reduce((s, p) => s + vol(p), 0);
  const out = []; let got = 0;
  for (const p of cand) { if (out.length >= max || (total > 0 && got >= 0.85 * total)) break; out.push(p); got += vol(p); }
  return out;
}

async function collectToken(mint, { gt, jup, raw, network = 'solana', withQuote = true, withPools = true, withOhlcv = true, token = null, now = Date.now }) {
  const net = network || 'solana';
  const addr = wrappedAddress(mint, net);
  const addrIsNative = isNativeToken(addr, net);
  const out = { token: null, pools: [], trades: {}, ohlcv: {}, quote: null, errors: {} };
  if (token) out.token = token; // already read a moment ago by the wallet look-up (price from the same snapshot)
  else {
    const tk = await gt.get('/networks/' + net + '/tokens/' + addr);
    if (!tk.__notFound && tk.data) out.token = tk.data.attributes;
  }
  if (out.token && withPools) {
    try {
      const pl = await gt.get('/networks/' + net + '/tokens/' + addr + '/pools?page=1');
      out.pools = ((pl.data) || []).map((d) => pick(d, net)).filter((p) => p.base === addr || p.quote === addr || (net !== 'solana' && addrIsNative && (isNativeAddress(p.base) || isNativeAddress(p.quote)))).sort((a, b) => +b.reserve_in_usd - +a.reserve_in_usd);
    } catch (e) { out.errors.pools = e.message; out.errors.poolsStatus = e.status || 502; }
  }
  if (net === 'solana' && withQuote && jup && raw) out.quote = await jup.quote(addr, raw);
  for (const [i, p] of out.pools.entries()) {
    if (!wantsTrades(p, i)) continue;
    try {
      const t = await gt.get('/networks/' + net + '/pools/' + p.address + '/trades');
      out.trades[p.address] = ((t.data) || []).map((d) => d.attributes);
    } catch (e) { out.errors.trades = e.message; }
  }
  if (withOhlcv) {
    const refPrice = out.token ? +out.token.price_usd || 0 : 0;
    for (const p of ohlcvPools(out.pools, gt.isPublic || gt.isDemo ? 1 : 3, addr, refPrice, net)) {
      try {
        const v = dailyVolumes(await gt.get('/networks/' + net + '/pools/' + p.address + '/ohlcv/day?aggregate=1&limit=' + (DAYS + 1) + '&currency=usd&include_empty_intervals=true'), now());
        if (v) out.ohlcv[p.address] = v;
      } catch (e) { out.errors.ohlcv = e.message; }
    }
  }
  return out;
}

const isAddress = (a, network) => (network === 'solana' ? isSolanaAddress(a) : network ? isEvmAddress(a) : (isSolanaAddress(a) || isEvmAddress(a)));
module.exports = { collectToken, isAddress, wantsTrades, dailyVolumes, ohlcvPools, pick };
