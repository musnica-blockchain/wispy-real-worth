'use strict';
// Jupiter quote API (read-only, no key): what the market would pay for the same sale right now. Used only as the auditor.
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BASE = 'https://lite-api.jup.ag/swap/v1/quote';

function makeJupiter(opts = {}) {
  const doFetch = opts.fetch || fetch;
  const base = (opts.env || process.env).JUPITER_QUOTE_URL || BASE;
  let last = 0; let chain = Promise.resolve();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const gap = opts.gapMs != null ? opts.gapMs : 1000; // public endpoint: at most ~1 request a second

  async function once(mint, raw) {
    const u = base + '?inputMint=' + mint + '&outputMint=' + USDC + '&amount=' + raw + '&slippageBps=50';
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = last + gap - Date.now(); if (wait > 0) await sleep(wait); last = Date.now();
      const res = await doFetch(u, { signal: AbortSignal.timeout(12000) });
      if (res.status === 429) { await sleep(2500 * (attempt + 1)); continue; }
      if (res.status === 400 || res.status === 404) return { error: 'no-route' };
      if (!res.ok) return { error: 'unavailable' };
      const j = await res.json();
      if (!(+j.outAmount > 0)) return { error: 'no-route' };
      return {
        outUsd: +j.outAmount / 1e6, impactPct: Math.abs(+j.priceImpactPct * 100) || 0,
        route: (j.routePlan || []).map((x) => ({ label: x.swapInfo && x.swapInfo.label, pct: x.percent })),
        at: Date.now(),
      };
    }
    return { error: 'busy' };
  }
  // calls are queued one by one so the pace holds even when several coins are checked at once
  function quote(mint, raw) {
    const next = chain.then(() => once(mint, raw), () => once(mint, raw));
    chain = next.catch(() => {});
    return next.catch(() => ({ error: 'unavailable' }));
  }
  return { quote };
}
module.exports = { makeJupiter, USDC };
