'use strict';

const SWAP_FEE = 0.003;
const DEFAULT_SIGMA = 0.2;
const MAX_DAYS = 3650;
const PCTS = [0.1, 0.25, 0.5, 1, 1.5, 2, 3, 4, 5, 7, 10, 14, 20, 28, 35, 50, 75, 100];

function sigmaFrom(points) {
  const c = (points || []).map((p) => p.c).filter((x) => x > 0);
  if (c.length < 24) return null;
  const r = [];
  for (let i = 1; i < c.length; i++) r.push(Math.log(c[i] / c[i - 1]));
  const m = r.reduce((s, x) => s + x, 0) / r.length;
  const v = r.reduce((s, x) => s + (x - m) ** 2, 0) / r.length;
  const s = Math.sqrt(v) * Math.sqrt(24);
  return Number.isFinite(s) && s > 0 ? Math.min(1, Math.max(0.02, s)) : null;
}

function estimateFromVolume({ amount, price, volume24, sigma, fees, reserve = 0, pcts = PCTS }) {
  const shown = amount * price;
  const sg = sigma || DEFAULT_SIGMA;
  const tx = fees && fees.perTxUsd > 0 ? fees.perTxUsd : 0;
  const approval = fees && fees.approvalUsd > 0 ? fees.approvalUsd : 0;
  const V = volume24 > 0 ? volume24 : 0;
  const base = { ok: true, estimated: true, shown, liquidity: reserve > 0 ? reserve : 0, volume24: V, volume7: null, volume7Days: null, split: [], pools: 0, onchainUsd: null, venues: { cexUsd: 0, dexUsd: 0 }, cex: null };
  if (!(shown > 0)) return { ...base, real: 0, haircutPct: 0, feesPct: 0, impactPct: 0, plan: {}, flags: [], networkFee: null, why: { sellNowUsd: 0, canSell: 'none', reasons: [{ code: 'ok', text: 'Nothing to sell' }] } };
  if (!(V > 0)) {
    const plan = {};
    for (const p of pcts) plan[p] = null;
    return { ...base, real: 0, haircutPct: 100, feesPct: 0, impactPct: 100, plan, flags: [{ id: 'novolume', level: 'watch', text: 'No trades in the last 24 hours, so there is nobody to sell to right now.' }], networkFee: null, why: { sellNowUsd: 0, canSell: 'none', reasons: [{ code: 'low-volume', text: 'No trades in 24 h' }] } };
  }
  const depth = reserve > 0 ? reserve / 2 : 0;
  const impact = (q) => Math.min(0.99, Math.max(sg * Math.sqrt(q / V), depth > 0 ? q / (depth + q) : 0));
  const net = (q) => Math.max(0, q * (1 - SWAP_FEE - impact(q)));
  const real = Math.min(shown, Math.max(0, net(shown) - tx - approval));
  const haircutPct = 100 * (1 - real / shown);
  const feesPct = Math.min(haircutPct, 100 * (SWAP_FEE + (tx + approval) / shown));
  const impactPct = Math.max(0, haircutPct - feesPct);
  const plan = {};
  const chunkTxs = {};
  for (const pct of pcts) {
    const cap = (pct / 100) * V;
    const days = Math.max(1, Math.ceil(shown / cap));
    if (days > MAX_DAYS) { plan[pct] = null; chunkTxs[pct] = null; continue; }
    const full = Math.floor(shown / cap);
    const rest = shown - full * cap;
    let chunked = full * (net(cap) - tx) + (rest > 1e-9 ? net(rest) - tx : 0) - approval;
    chunked = Math.min(shown, Math.max(0, chunked));
    plan[pct] = { days, perDayUsd: Math.min(cap, shown), chunkedRealUsd: chunked, savedUsd: Math.max(0, chunked - real), lossUsd: shown - chunked, lossPct: (100 * (shown - chunked)) / shown };
    chunkTxs[pct] = full + (rest > 1e-9 ? 1 : 0);
  }
  const reasons = [{ code: 'volume-estimate', text: 'Estimated from 24 h volume' }];
  if (impactPct >= 5) reasons.push({ code: 'big-impact', text: 'Your sale moves the price ' + Math.round(impactPct) + '%' });
  if (shown > V) reasons.push({ code: 'low-volume', text: 'Bag is bigger than 24 h volume' });
  const flags = [{ id: 'estimate', level: 'watch', text: 'Estimated from the 24 h trading volume and recent price swings: no pool or exchange depth was found for this coin.' }];
  return {
    ...base, real, haircutPct, feesPct, impactPct, plan, flags,
    networkFee: fees ? { perTxUsd: tx, transferUsd: fees.transferUsd || 0, approvalUsd: approval, nowUsd: tx + approval, chunkTxs, nativeUsd: fees.nativeUsd, gasGwei: fees.gasGwei, source: fees.source } : null,
    why: { sellNowUsd: real, canSell: haircutPct >= 50 ? 'part' : 'all', reasons },
  };
}

module.exports = { estimateFromVolume, sigmaFrom, SWAP_FEE, DEFAULT_SIGMA, MAX_DAYS, PCTS };
