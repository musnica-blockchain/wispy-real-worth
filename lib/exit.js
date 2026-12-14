'use strict';
// Real Worth maths: from CoinGecko on-chain data (token price, pools, recent trades of the top pools) to
// "what you would get if you sold today" and "how many days to get out". Pure functions, no network.
// The pool models and their calibration are in estimate.js and were tested against live Jupiter quotes (spike/RESULTS.md).
const E = require('./estimate');
const { summarise, cexSell } = require('./cex');

const PLAN_PCTS = [0.5, 1, 1.5, 2, 3, 4, 5, 7, 10, 14, 20, 28, 35, 50, 75, 100]; // sell at most this % of the daily trading volume
const SIM_MAX_DAYS = 365;
const SOL_CONC_FEE = 0.0004;
const MIN_OHLCV_DAYS = 3;

// 7-day average daily volume (USD) from the daily candles of the biggest pools (CoinGecko OHLCV). The pools we read cover a share of
// the 24 h volume; the rest is scaled up by that share. Returns null when there is too little history.
function volume7(ups, ohlcv, volume24) {
  if (!ohlcv) return null;
  let sumAvg = 0; let covered = 0; let days = 0;
  for (const p of ups) {
    const s = ohlcv[p.addr];
    if (!Array.isArray(s) || s.length < MIN_OHLCV_DAYS) continue;
    sumAvg += s.reduce((a, b) => a + b, 0) / s.length;
    covered += +(p.raw.volume_usd && p.raw.volume_usd.h24) || 0;
    days = Math.max(days, s.length);
  }
  if (!(sumAvg > 0)) return null;
  const share = volume24 > 0 && covered > 0 ? Math.min(1, covered / volume24) : 1;
  if (volume24 > 0 && share < 0.25) return null;
  return { usd: sumAvg / share, days, coverage: share };
}

// EVM pool names often include the published fee tier, e.g. "ENS / WETH 0.3%" -> 0.003.
function poolNameFee(name) {
  if (typeof name !== 'string') return null;
  const m = name.match(/\s(\d+(?:\.\d+)?)%\s*$/);
  if (!m) return null;
  const f = Number(m[1]) / 100;
  return f > 0 && f <= 0.1 ? f : null;
}

// Calibration used by the spike (frozen before the out-of-sample run): flow-fitted depth for concentrated pools,
// fee read from the trades, price pinned to the token's reported price.
function buildContext(addr, pools, trades, refPrice, network = 'solana') {
  const ups = E.usablePools(addr, pools, network);
  const fits = {};
  const feeFit = {};
  for (const p of ups) {
    const t = trades && trades[p.addr];
    if (!t) continue;
    if (p.kind === 'clmm' || p.kind === 'dlmm') fits[p.addr] = E.fitDepth(t, addr, E.DEFAULT_FEE[p.kind], network);
    const r = E.fitFee(t, addr, p.reserve / 2, network);
    if (r) feeFit[p.addr] = r.fee;
  }
  return {
    network, fits, prior: { clmm: 1, dlmm: 1 }, refPrice, priceMode: 'ref',
    feeOf: (p) => {
      if (feeFit[p.addr] != null) return feeFit[p.addr];
      if (network === 'solana') {
        // SOL/USDC concentrated pools charge 0.01-0.05% (Orca, Raydium CLMM, Meteora), not the 0.25% default of a generic pool
        return addr === E.SOL && (p.kind === 'clmm' || p.kind === 'dlmm') ? SOL_CONC_FEE : E.DEFAULT_FEE[p.kind];
      }
      const nf = poolNameFee(p.raw && p.raw.name);
      return nf != null ? nf : E.DEFAULT_FEE[p.kind];
    },
  };
}

// USD received when selling `amount` tokens (null when no usable pool).
const sell = (addr, pools, amount, ctx) => E.estimateSale(addr, pools, amount, ctx);

// Junk guard (lead from the spike): CoinGecko lists look-alike pools with a fake price and a huge reserve.
// Keep only pools whose own price is within 25% of the token's reported price.
function cleanPools(addr, pools, price, tokenReserve = 0, network = 'solana') {
  const ok = new Set(E.usablePools(addr, pools, network).filter((p) => {
    if (Math.abs(p.price / price - 1) >= 0.25) return false;
    // Reject zero-volume one-sided pools whose reported reserve wildly exceeds CoinGecko's own token reserve.
    const vol24 = +(p.raw.volume_usd && p.raw.volume_usd.h24) || 0;
    if (tokenReserve > 0 && p.reserve > tokenReserve * 10 && !(vol24 > 0)) return false;
    return true;
  }).map((p) => p.addr));
  return pools.filter((p) => ok.has(p.address));
}

// Best way to sell `tokens` now: the exchange order books (cex.js) and the on-chain pools (estimate.js) are filled by marginal cost, so the split
// is the cheapest one. Both curves are concave, so a ternary search over "tokens sent to the exchanges" finds the best split; the all-pools and
// all-exchange options are compared as well because a network fee is paid once per route used. Anything no venue can take is counted as $0.
// fees = {perTxUsd, approvalUsd, transferUsd} or null (no network fees). first = pay the one-time approval.
function route(addr, pools, ctx, venues, price, tokens, fees, first = true) {
  const hasCex = venues && venues.length > 0;
  const dexOnly = (x) => { if (!(x > 0)) return 0; const e = sell(addr, pools, x, ctx); return e ? Math.min(e.outUsd, x * price) : 0; };
  const cexCap = hasCex ? venues.reduce((s, v) => s + v.depthUsd, 0) / price : 0;
  const eval_ = (y) => {
    const c = y > 0 && hasCex ? cexSell(venues, y * price) : null;
    const yTok = c ? c.soldUsd / price : 0;
    const dTok = tokens - yTok;
    const dOut = dexOnly(dTok);
    const swap = dOut > 0; const move = !!c && c.soldUsd > 0;
    const fee = fees ? (move ? fees.transferUsd : 0) + (swap ? fees.perTxUsd + (first ? fees.approvalUsd : 0) : 0) : 0;
    const gross = (c ? c.outUsd : 0) + dOut;
    return { gross, net: gross - fee, fee, cex: c, cexTok: yTok, dexTok: swap ? dTok : 0, unsoldTok: swap ? 0 : dTok, swap, move };
  };
  let best = eval_(0);
  if (hasCex) {
    const ymax = Math.min(tokens, cexCap);
    let lo = 0; let hi = ymax;
    for (let i = 0; i < 40; i++) {
      const m1 = lo + (hi - lo) / 3; const m2 = hi - (hi - lo) / 3;
      if (eval_(m1).gross < eval_(m2).gross) lo = m1; else hi = m2;
    }
    for (const y of [(lo + hi) / 2, ymax]) { const r = eval_(y); if (r.net > best.net) best = r; }
  }
  return best;
}

function analyse({ addr, amount, price, pools: allPools, trades, ohlcv, tokenReserve = 0, network = 'solana', cexVenues = [], fees = null, cexDown = false }) {
  const feesAsked = fees !== null && fees !== undefined; // false = asked, but the network has no data
  if (fees === false) fees = null;
  const shown = amount * price;
  const pools = cleanPools(addr, allPools, price, tokenReserve, network);
  const ctx = buildContext(addr, pools, trades, price, network);
  const ups = E.usablePools(addr, pools, network);
  const liquidity = ups.reduce((s, p) => s + p.reserve, 0);
  const volume24 = ups.reduce((s, p) => s + (+(p.raw.volume_usd && p.raw.volume_usd.h24) || 0), 0);
  const v7 = volume7(ups, ohlcv, volume24);
  const venues = cexVenues || [];
  const cexInfo = venues.length ? summarise(venues, []) : null;
  const cexVol = cexInfo ? cexInfo.volume24Usd : 0;
  const cexDepth = cexInfo ? cexInfo.depthUsd : 0;
  // The exit plan rests on the 7-day average when we have it (one busy or dead day should not decide it), else on the last 24 h.
  // Exchange volume (24 h, the only figure CoinGecko gives per pair) counts as well: the daily capacity is the combined one.
  const basis = (v7 ? v7.usd : volume24) + cexVol;
  const est = sell(addr, pools, amount, ctx);
  if (!est && !venues.length) return { ok: false, shown, why: { sellNowUsd: 0, canSell: 'none', reasons: [{ code: 'no-pools', text: 'No usable pool found' }] }, reason: network === 'solana' ? 'CoinGecko shows no pool that pairs this coin with SOL or a stablecoin.' : 'CoinGecko shows no pool that pairs this coin with the network\'s native coin or a stablecoin.', liquidity, volume24 };

  const best = route(addr, pools, ctx, venues, price, amount, fees, true);
  const real = Math.max(0, Math.min(best.net, shown));
  // What a tiny sale (1e-6 of pool liquidity, capped at amount/1000) loses (fees, the SOL hop, the exchange spread). The rest is price impact.
  const tinyAmt = Math.min(amount / 1000, liquidity > 0 && price > 0 ? (liquidity * 1e-6) / price : amount / 1000);
  const tiny = tinyAmt > 0 ? route(addr, pools, ctx, venues, price, tinyAmt, null) : null;
  const tradeFeesPct = tiny && tinyAmt * price > 0 ? Math.max(0, 100 * (1 - tiny.gross / (tinyAmt * price))) : 0;
  const netFeeNow = fees ? best.fee : 0;
  const haircutPct = shown > 0 ? 100 * (1 - real / shown) : 0;
  const feesPct = Math.min(haircutPct, tradeFeesPct + (shown > 0 ? 100 * netFeeNow / shown : 0));
  const impactPct = Math.max(0, haircutPct - feesPct);

  // Exit plan: never sell more than N% of the combined daily volume in one day. Simulation with today's venues, not a forecast.
  const plan = {}; const chunkTxs = {};
  const txCount = (r) => (r.swap ? 1 : 0) + (r.move ? 1 : 0);
  for (const pct of PLAN_PCTS) {
    const cap = (pct / 100) * basis;
    if (!(cap > 0) || !(shown > 0)) { plan[pct] = null; chunkTxs[pct] = null; continue; }
    const days = Math.max(1, Math.ceil(shown / cap));
    let chunkedReal = real; let chunkUsd = shown; let txs = txCount(best);
    // Past a year a "same pools every day" simulation says nothing: No data.
    if (days > SIM_MAX_DAYS) { plan[pct] = null; chunkTxs[pct] = null; continue; }
    if (days > 1) {
      const chunkTokens = amount * (cap / shown);
      const full = Math.floor(amount / chunkTokens);
      const rest = amount - full * chunkTokens;
      const one = route(addr, pools, ctx, venues, price, chunkTokens, fees, false);
      const first = route(addr, pools, ctx, venues, price, chunkTokens, fees, true);
      const last = rest > 0 ? route(addr, pools, ctx, venues, price, rest, fees, false) : null;
      // every day pays its own transactions; the one-time approval is paid on day one
      chunkedReal = full * one.net + (full > 0 ? first.net - one.net : 0) + (last ? last.net : 0);
      txs = full * txCount(one) + (last ? txCount(last) : 0);
      chunkUsd = cap;
    }
    chunkedReal = Math.max(0, chunkedReal);
    plan[pct] = { days, perDayUsd: Math.min(chunkUsd, shown), chunkedRealUsd: Math.min(chunkedReal, shown), savedUsd: Math.max(0, chunkedReal - real), lossUsd: Math.max(0, shown - chunkedReal), lossPct: 100 * Math.max(0, shown - chunkedReal) / shown };
    chunkTxs[pct] = txs;
  }

  const capacity = liquidity + cexDepth;
  const where = venues.length ? 'pool and exchange money' : 'pool money';
  const flags = [];
  if (capacity > 0 && shown / capacity >= 0.01) {
    const r = shown / capacity;
    flags.push({ id: 'size', level: r >= 0.1 ? 'watch' : 'info', text: r > 10 ? 'This position is worth more than 10 times all the ' + where + ' we can see for this coin.' : 'This position is ' + pctText(100 * r) + ' of all the ' + where + ' we can see for this coin.' });
  }
  if (v7 && volume24 > 3 * v7.usd) flags.push({ id: 'spike', level: 'info', text: 'Trading in the last 24 h was more than 3 times the 7-day average, so the exit plan uses the average.' });
  if (capacity > 0 && shown >= capacity) flags.push({ id: 'ceiling', level: 'watch', text: network === 'solana' ? 'A sale this big is beyond what the pools can absorb. Treat this number as a ceiling: the real price can be much lower (see the proof panel).' : 'A sale this big is beyond what the pools can absorb. Treat this number as a ceiling: the real price can be much lower.' });
  if (shown > volume24 + cexVol && (volume24 > 0 || cexVol > 0)) flags.push({ id: 'volume', level: 'watch', text: venues.length ? 'The pools and exchanges traded less than this position is worth in the last 24 h.' : 'The pools traded less than this position is worth in the last 24 h.' });
  if (!(volume24 > 0) && !(cexVol > 0)) flags.push({ id: 'novolume', level: 'watch', text: 'No trading volume in the last 24 h was found in these pools.' });
  if (est && est.nPools === 1 && !best.move) flags.push({ id: 'onepool', level: 'info', text: 'Only one pool was usable, so the whole sale goes through it.' });
  if (best.unsoldTok > amount * 0.005) flags.push({ id: 'beyond', level: 'watch', text: 'About ' + pctText(100 * best.unsoldTok / amount) + ' of this position is bigger than the exchange books and pools we can see. It is counted as $0 here (No data).' });
  if (venues.length && best.dexTok > 0 && best.cexTok * price >= 0.99 * cexDepth) flags.push({ id: 'cexdepth', level: 'info', text: 'This sale uses up all the exchange order book we can see within 2% of the price, so the pools take the rest.' });
  if (fees && shown > 0 && netFeeNow / shown >= 0.05) flags.push({ id: 'gas', level: netFeeNow / shown >= 0.5 ? 'watch' : 'info', text: 'Network fees take ' + pctText(100 * netFeeNow / shown) + ' of this position.' });
  if (cexDown) flags.push({ id: 'cexdown', level: 'info', text: 'Exchange order books: No data right now, only the on-chain pools are counted.' });
  if (feesAsked && !fees) flags.push({ id: 'nofee', level: 'info', text: 'Network fees: No data for this network, they are not subtracted.' });

  const cexUsd = best.cexTok * price; const dexUsd = best.dexTok * price;
  const dexSplit = best.dexTok > 0 ? sell(addr, pools, best.dexTok, ctx) : null;
  const cex = cexInfo ? { ...summarise(venues, best.cex ? best.cex.byVenue : []) } : null;
  const why = buildWhy({ shown, real, impactPct, feesPct, liquidity, volume24, cexVol, cexDepth, pools: est ? est.nPools : 0, unsold: best.unsoldTok > amount * 0.005, netFeeNow, haircutPct, hasFees: !!fees });
  return {
    ok: true, why, shown, real, haircutPct, feesPct, impactPct, liquidity, volume24, volume7: v7 ? v7.usd : null, volume7Days: v7 ? v7.days : null, plan, flags,
    split: (dexSplit || est || { split: [] }).split.map((s) => ({ dex: s.dex, share: s.share * (dexSplit ? best.dexTok / amount : 1) })), pools: est ? est.nPools : 0,
    onchainUsd: est ? Math.min(est.outUsd, shown) : null, venues: { cexUsd, dexUsd }, cex,
    networkFee: fees ? { perTxUsd: fees.perTxUsd, transferUsd: fees.transferUsd, approvalUsd: fees.approvalUsd, nowUsd: netFeeNow, chunkTxs, nativeUsd: fees.nativeUsd, gasGwei: fees.gasGwei, source: fees.source } : null,
  };
}
// Short truthful reasons, each backed by a field of this answer. Never guessed.
function buildWhy(x) {
  const r = []; const add = (code, text) => r.push({ code, text });
  if (x.pools === 0 && !(x.cexDepth > 0)) add('no-pools', 'No usable pool found');
  else if (x.pools === 1 && !(x.cexDepth > 0)) add('thin-liquidity', 'Only one pool to sell into');
  if (x.liquidity > 0 && x.shown >= 0.1 * (x.liquidity + x.cexDepth)) add('thin-liquidity', 'Pools are small next to your bag');
  if (!(x.volume24 > 0) && !(x.cexVol > 0)) add('low-volume', 'No trading volume in 24 h');
  else if (x.shown > x.volume24 + x.cexVol) add('low-volume', 'Bag is bigger than 24 h volume');
  if (x.impactPct >= 5) add('big-impact', 'Your sale moves the price ' + Math.round(x.impactPct) + '%');
  if (x.hasFees && x.feesPct >= 5) add('fees-eat-it', 'Fees take ' + Math.round(x.feesPct) + '%');
  if (x.cexDepth > 0) add('exchange-depth', 'Exchange order books help');
  if (x.unsold) add('thin-liquidity', 'Part is bigger than all depth seen');
  const seen = new Set(); const reasons = r.filter((e) => (seen.has(e.text) ? false : seen.add(e.text)));
  const canSell = x.real <= 0 ? 'none' : (x.unsold || x.haircutPct >= 50 ? 'part' : 'all');
  if (!reasons.length || (reasons.length === 1 && reasons[0].code === 'exchange-depth')) reasons.push({ code: 'ok', text: 'Deep enough to sell' });
  return { sellNowUsd: x.real, canSell, reasons };
}
const pctText = (x) => (x >= 10 ? Math.round(x) : x >= 1 ? x.toFixed(1) : x.toFixed(2)) + '%';

// Our miss against a live Jupiter quote for the same sale, in % of what Jupiter pays.
function errorPct(est, jup) { return jup > 0 ? (100 * (est - jup)) / jup : null; }

module.exports = { volume7, analyse, buildContext, cleanPools, sell, errorPct, PLAN_PCTS, SIM_MAX_DAYS };
