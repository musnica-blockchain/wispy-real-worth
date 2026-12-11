'use strict';
// Real Worth maths: from CoinGecko on-chain data (token price, pools, recent trades of the top pools) to
// "what you would get if you sold today" and "how many days to get out". Pure functions, no network.
// The pool models and their calibration are in estimate.js and were tested against live Jupiter quotes (spike/RESULTS.md).
const E = require('./estimate');

const PLAN_PCTS = [5, 10, 20]; // sell at most this % of the daily trading volume
const SIM_MAX_DAYS = 90;

// Calibration used by the spike (frozen before the out-of-sample run): flow-fitted depth for concentrated pools,
// fee read from the trades, price pinned to the token's reported price.
function buildContext(addr, pools, trades, refPrice) {
  const ups = E.usablePools(addr, pools);
  const fits = {};
  const feeFit = {};
  for (const p of ups) {
    const t = trades && trades[p.addr];
    if (!t) continue;
    if (p.kind === 'clmm' || p.kind === 'dlmm') fits[p.addr] = E.fitDepth(t, addr, E.DEFAULT_FEE[p.kind]);
    const r = E.fitFee(t, addr, p.reserve / 2);
    if (r) feeFit[p.addr] = r.fee;
  }
  return {
    fits, prior: { clmm: 1, dlmm: 1 }, refPrice, priceMode: 'ref',
    feeOf: (p) => (feeFit[p.addr] != null ? feeFit[p.addr] : E.DEFAULT_FEE[p.kind]),
  };
}

// USD received when selling `amount` tokens (null when no usable pool).
const sell = (addr, pools, amount, ctx) => E.estimateSale(addr, pools, amount, ctx);

// Junk guard (lead from the spike): CoinGecko lists look-alike pools with a fake price and a huge reserve.
// Keep only pools whose own price is within 25% of the token's reported price.
function cleanPools(addr, pools, price) {
  const ok = new Set(E.usablePools(addr, pools).filter((p) => Math.abs(p.price / price - 1) < 0.25).map((p) => p.addr));
  return pools.filter((p) => ok.has(p.address));
}

function analyse({ addr, amount, price, pools: allPools, trades }) {
  const shown = amount * price;
  const pools = cleanPools(addr, allPools, price);
  const ctx = buildContext(addr, pools, trades, price);
  const ups = E.usablePools(addr, pools);
  const liquidity = ups.reduce((s, p) => s + p.reserve, 0);
  const volume24 = ups.reduce((s, p) => s + (+(p.raw.volume_usd && p.raw.volume_usd.h24) || 0), 0);
  const est = sell(addr, pools, amount, ctx);
  if (!est) return { ok: false, shown, reason: 'CoinGecko shows no pool that pairs this coin with SOL or a stablecoin.', liquidity, volume24 };

  const real = Math.min(est.outUsd, shown);
  // What a tiny sale of the same coin loses (fees, the SOL hop). The rest of the haircut is price impact of the size.
  const tiny = sell(addr, pools, amount / 1000, ctx);
  const feesPct = tiny ? Math.max(0, 100 * (1 - tiny.outUsd / (shown / 1000))) : 0;
  const haircutPct = shown > 0 ? 100 * (1 - real / shown) : 0;
  const impactPct = Math.max(0, haircutPct - feesPct);

  // Exit plan: never sell more than N% of the daily volume in one day. Simulation with today's pools, not a forecast.
  const plan = {};
  for (const pct of PLAN_PCTS) {
    const cap = (pct / 100) * volume24;
    if (!(cap > 0) || !(shown > 0)) { plan[pct] = null; continue; }
    const days = Math.max(1, Math.ceil(shown / cap));
    let chunkedReal = real; let chunkUsd = shown;
    // Past about 3 months a "same pools every day" simulation says nothing: give the days only.
    if (days > SIM_MAX_DAYS) { plan[pct] = { days, perDayUsd: cap, chunkedRealUsd: null, savedUsd: null }; continue; }
    if (days > 1) {
      const chunkTokens = amount * (cap / shown);
      const full = Math.floor(amount / chunkTokens);
      const rest = amount - full * chunkTokens;
      const one = sell(addr, pools, chunkTokens, ctx);
      chunkedReal = full * one.outUsd + (rest > 0 ? sell(addr, pools, rest, ctx).outUsd : 0);
      chunkUsd = cap;
    }
    plan[pct] = { days, perDayUsd: Math.min(chunkUsd, shown), chunkedRealUsd: Math.min(chunkedReal, shown), savedUsd: Math.max(0, chunkedReal - real) };
  }

  const flags = [];
  if (liquidity > 0 && shown / liquidity >= 0.01) {
    const r = shown / liquidity;
    flags.push({ id: 'size', level: r >= 0.1 ? 'watch' : 'info', text: r > 10 ? 'This position is worth more than 10 times all the pool money we can see for this coin.' : 'This position is ' + pctText(100 * r) + ' of all the pool money we can see for this coin.' });
  }
  if (volume24 > 0 && shown > volume24) flags.push({ id: 'volume', level: 'watch', text: 'The pools traded less than this position is worth in the last 24 h.' });
  if (!(volume24 > 0)) flags.push({ id: 'novolume', level: 'watch', text: 'No trading volume in the last 24 h was found in these pools.' });
  if (est.nPools === 1) flags.push({ id: 'onepool', level: 'info', text: 'Only one pool was usable, so the whole sale goes through it.' });

  return {
    ok: true, shown, real, haircutPct, feesPct, impactPct, liquidity, volume24, plan, flags,
    split: est.split.map((s) => ({ dex: s.dex, share: s.share })), pools: est.nPools,
  };
}
const pctText = (x) => (x >= 10 ? Math.round(x) : x >= 1 ? x.toFixed(1) : x.toFixed(2)) + '%';

// Our miss against a live Jupiter quote for the same sale, in % of what Jupiter pays.
function errorPct(est, jup) { return jup > 0 ? (100 * (est - jup)) / jup : null; }

module.exports = { analyse, buildContext, cleanPools, sell, errorPct, PLAN_PCTS, SIM_MAX_DAYS };
