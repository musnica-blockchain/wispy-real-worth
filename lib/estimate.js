'use strict';
// Exit-value estimator: what would you get (in USD) if you sold `amount` tokens now, from CoinGecko on-chain data only.
// Per pool type model, then the sale is split across pools the way a router would (greedy best marginal price).
const { WRAPPED_NATIVE, isNativeAddress, isNativeToken, isEvmStable, wrappedAddress, normAddr } = require('./networks');

const SOL = 'So11111111111111111111111111111111111111112';
const STABLES = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', // USD1
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
]);
const MAJOR_QUOTES = new Set([SOL, ...STABLES]);

// pool model by CoinGecko dex id
function poolKind(dex) {
  if (dex === 'pump-fun') return 'pumpcurve';
  if (dex === 'raydium-clmm' || dex === 'orca' || dex === 'pancakeswap-v3-solana') return 'clmm';
  if (dex === 'meteora' || dex === 'meteora-dlmm-pro' || dex === 'meteora-dlmm') return 'dlmm';
  if (typeof dex === 'string' && /(?:^|[-_])(v3|v4|clmm|slipstream)(?:[-_]|$)/i.test(dex)) return 'clmm';
  return 'cp'; // pumpswap, raydium (AMM v4 / CPMM), meteora-damm-v2, uniswap_v2, sushiswap, others
}

// Parse "BASE / QUOTE 0.3%" -> { base: 'BASE', quote: 'QUOTE' } for 2-token EVM pool names.
function parsePoolSymbols(name) {
  if (typeof name !== 'string' || !name.includes('/')) return { base: '', quote: '' };
  const clean = name.replace(/\s+\d+(?:\.\d+)?%\s*$/, '');
  const parts = clean.split('/').map((s) => s.trim());
  if (parts.length !== 2) return { base: '', quote: '' };
  return { base: parts[0], quote: parts[1] };
}

function poolQuoteInfo(p, isBase) {
  const syms = parsePoolSymbols(p.name);
  return {
    addr: isBase ? p.quote : p.base,
    price: +(isBase ? p.quote_token_price_usd : p.base_token_price_usd),
    symbol: isBase ? (p.quote_symbol || syms.quote) : (p.base_symbol || syms.base),
    selfSymbol: isBase ? (p.base_symbol || syms.base) : (p.quote_symbol || syms.quote),
    selfPrice: +(isBase ? p.base_token_price_usd : p.quote_token_price_usd),
  };
}

function isStableQuote(addr, { network = 'solana', symbol = '', price = 0 } = {}) {
  if (network === 'solana') return STABLES.has(addr);
  return isEvmStable(symbol, price);
}

function isMajorQuote(addr, { network = 'solana', symbol = '', price = 0 } = {}) {
  if (network === 'solana') return MAJOR_QUOTES.has(addr);
  const lo = normAddr(addr, network);
  if (WRAPPED_NATIVE[network] && (lo === WRAPPED_NATIVE[network] || isNativeAddress(lo))) return true;
  return isEvmStable(symbol, price);
}
// published fee schedules; the name/pool_fee fields are empty on Solana, so these are defaults (can be refined from trades)
const DEFAULT_FEE = { pumpcurve: 0.0125, cp: 0.0025, clmm: 0.0025, dlmm: 0.0025 };

const PUMP_K = 30 * 1073000000; // pump.fun bonding curve: virtual SOL (30) x virtual tokens (1.073e9) at launch

function median(a) { const s = a.slice().sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; }

// Which pools can take a sale of `token` into USD (directly or via one native-coin hop)? Returns normalised pool records.
function usablePools(token, pools, network = 'solana') {
  const out = [];
  if (network === 'solana') {
    for (const p of pools) {
      const isBase = p.base === token;
      const other = isBase ? p.quote : p.base;
      if (p.base !== token && p.quote !== token) continue;
      const okOther = STABLES.has(token) ? false : (token === SOL ? STABLES.has(other) : MAJOR_QUOTES.has(other));
      if (!okOther) continue;
      const price = +(isBase ? p.base_token_price_usd : p.quote_token_price_usd);
      const reserve = +p.reserve_in_usd;
      if (!(price > 0) || !(reserve > 0)) continue;
      out.push({ addr: p.address, dex: p.dex, kind: poolKind(p.dex), isBase, other, viaSol: other === SOL, price, reserve,
        priceNative: +(isBase ? p.base_token_price_native_currency : p.quote_token_price_native_currency), raw: p });
    }
    return out;
  }
  const tok = wrappedAddress(token, network);
  const tokIsNative = isNativeToken(tok, network);
  for (const p of pools) {
    const pBase = normAddr(p.base, network);
    const pQuote = normAddr(p.quote, network);
    const isBase = pBase === tok || (tokIsNative && isNativeAddress(pBase));
    const isQuote = pQuote === tok || (tokIsNative && isNativeAddress(pQuote));
    if (!isBase && !isQuote) continue;
    const other = isBase ? pQuote : pBase;
    const qInfo = poolQuoteInfo(p, isBase);
    if (isEvmStable(qInfo.selfSymbol, qInfo.selfPrice)) continue;
    const okOther = tokIsNative
      ? isStableQuote(other, { network, symbol: qInfo.symbol, price: qInfo.price })
      : isMajorQuote(other, { network, symbol: qInfo.symbol, price: qInfo.price });
    if (!okOther) continue;
    const price = +(isBase ? p.base_token_price_usd : p.quote_token_price_usd);
    const reserve = +p.reserve_in_usd;
    if (!(price > 0) || !(reserve > 0)) continue;
    out.push({ addr: p.address, dex: p.dex, kind: poolKind(p.dex), isBase, other, viaSol: isNativeToken(other, network), price, reserve,
      priceNative: +(isBase ? p.base_token_price_native_currency : p.quote_token_price_native_currency), raw: p });
  }
  return out;
}

function sameToken(a, token, network = 'solana') {
  if (network === 'solana') return a === token;
  const loA = normAddr(a, network);
  const tok = wrappedAddress(token, network);
  return loA === tok || (isNativeToken(tok, network) && isNativeAddress(loA));
}

// Flow regression: for any AMM the mid price is a function of net flow; ln-price change ~ (2/D) x net signed USD flow.
// Returns {depth, r, n} with depth in USD on our token's side, or null.
function fitDepth(trades, token, fee, network = 'solana') {
  const arr = (trades || []).filter((t) => !t.is_anomalous).slice().reverse(); // chronological
  const pts = [];
  for (const t of arr) {
    const buy = sameToken(t.to_token_address, token, network);
    const e = +(buy ? t.price_to_in_usd : t.price_from_in_usd);
    const v = +t.volume_in_usd;
    if (!(e > 0) || !(v > 0)) continue;
    pts.push({ mid: buy ? e / (1 + fee) : e / (1 - fee), flow: buy ? v : -v, v });
  }
  if (pts.length < 40) return null;
  const k = Math.max(5, Math.floor(pts.length / 14));
  const bk = [];
  for (let i = 0; i + k <= pts.length; i += k) {
    const sl = pts.slice(i, i + k);
    bk.push({ lp: Math.log(median(sl.map((x) => x.mid))), flow: sl.reduce((s, x) => s + x.flow, 0) });
  }
  let sxy = 0, sxx = 0, syy = 0;
  for (let j = 1; j < bk.length; j++) {
    const dy = bk[j].lp - bk[j - 1].lp; const F = (bk[j].flow + bk[j - 1].flow) / 2;
    sxy += dy * F; sxx += F * F; syy += dy * dy;
  }
  if (sxx <= 0 || syy <= 0) return null;
  const b = sxy / sxx; const r = sxy / Math.sqrt(sxx * syy);
  if (!(b > 0)) return { depth: null, r, n: bk.length - 1 };
  return { depth: 2 / b, r, n: bk.length - 1 };
}

// Fee from trades: consecutive buy/sell pairs of small trades differ by about 2 x fee (price drift cancels in the median).
function fitFee(trades, token, depthUsd, network = 'solana') {
  const arr = (trades || []).filter((t) => !t.is_anomalous).slice().reverse();
  const small = [];
  for (const t of arr) {
    const buy = sameToken(t.to_token_address, token, network);
    const e = +(buy ? t.price_to_in_usd : t.price_from_in_usd); const v = +t.volume_in_usd;
    if (e > 0 && v >= 0.5 && (!depthUsd || v <= Math.max(3, 0.003 * depthUsd))) small.push({ buy, e });
  }
  const ratios = [];
  for (let i = 1; i < small.length; i++) {
    if (small[i].buy !== small[i - 1].buy) { const b = small[i].buy ? small[i] : small[i - 1]; const s = small[i].buy ? small[i - 1] : small[i]; ratios.push(b.e / s.e); }
  }
  if (ratios.length < 6) return null;
  const f = (median(ratios) - 1) / 2;
  return f > 0 && f < 0.05 ? { fee: f, n: ratios.length } : null;
}

// effective constant-product depth (USD on our token's side) of one pool
function poolDepth(p, ctx) {
  if (p.kind === 'pumpcurve') {
    const solUsd = p.isBase ? +p.raw.quote_token_price_usd : +p.raw.base_token_price_usd;
    const vs = Math.sqrt(p.priceNative * PUMP_K); // virtual SOL reserve implied by the price
    return { depth: vs * solUsd, how: 'curve-constants' };
  }
  const half = p.reserve / 2;
  if (p.kind === 'cp') return { depth: half, how: 'reserve/2' };
  // concentrated: use the flow fit when it is clear, else the prior multiple of reserve/2
  const f = ctx.fits && ctx.fits[p.addr];
  if (f && f.depth && f.r >= (ctx.minR || 0.5)) return { depth: f.depth, how: 'flow-fit r=' + f.r.toFixed(2) };
  return { depth: half * (ctx.prior ? ctx.prior[p.kind] : 1), how: 'prior' };
}

// Sell `amount` tokens. Returns USD out, split, haircut vs the best pool's mid price.
function estimateSale(token, pools, amount, ctx = {}) {
  const ups = usablePools(token, pools, ctx.network || 'solana').filter((p) => p.reserve >= (ctx.minReserve || 0));
  if (!ups.length) return null;
  const fee = ctx.fee || DEFAULT_FEE;
  const refPrice = ctx.refPrice || median(ups.map((p) => p.price)); // robust mid across pools
  const hopCost = ctx.hopCost != null ? ctx.hopCost : 0.0003;
  const cs = ups.filter((p) => Math.abs(p.price / refPrice - 1) < 0.25).map((p) => {
    const q = ctx.priceMode === 'ref' && ctx.refPrice ? { ...p, price: ctx.refPrice } : p;
    const d = poolDepth(q, ctx);
    return { p: q, D: d.depth, how: d.how, f: (ctx.feeOf ? ctx.feeOf(q) : fee[q.kind]), used: 0 };
  }).filter((c) => c.D > 0);
  if (!cs.length) return null;
  // constant-product-with-fee output (USD at pool price) for selling x tokens into pool c; overflow-safe, SOL hop per pool
  const outUsd = (c, x) => {
    const s = x * c.p.price * (1 - c.f);
    if (!(s > 0)) return 0;
    const rawOut = Number.isFinite(s) ? c.D / (1 + c.D / s) : c.D;
    return c.p.viaSol ? rawOut * (1 - hopCost) : rawOut;
  };
  const N = 400; const chunk = amount / N;
  let total = 0;
  for (let i = 0; i < N; i++) {
    let best = null, bestGain = -1;
    for (const c of cs) { const gain = outUsd(c, c.used + chunk) - outUsd(c, c.used); if (gain > bestGain) { bestGain = gain; best = c; } }
    if (!best) break;
    best.used += chunk; total += bestGain;
  }
  const weightedUsed = cs.filter((c) => c.used > 0);
  return { outUsd: total, refPrice, shown: amount * refPrice,
    split: weightedUsed.map((c) => ({ dex: c.p.dex, kind: c.p.kind, share: c.used / amount, depth: Math.round(c.D), how: c.how })),
    nPools: cs.length };
}

module.exports = { estimateSale, usablePools, fitDepth, fitFee, poolDepth, poolKind, DEFAULT_FEE, MAJOR_QUOTES, SOL, STABLES, median, isMajorQuote, isStableQuote, isEvmStable, parsePoolSymbols, poolQuoteInfo };
