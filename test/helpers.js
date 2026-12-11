'use strict';
const fs = require('fs');
const path = require('path');
// Real saved CoinGecko + Jupiter snapshots from the spike (11 Dec 2026): token, pools, trades and live quotes.
const FIX = path.join(__dirname, '..', 'spike', 'fixtures');
const snap = (run, sym) => JSON.parse(fs.readFileSync(path.join(FIX, run, sym + '.json'), 'utf8'));
const allSnaps = () => ['run1', 'run2'].flatMap((run) => fs.readdirSync(path.join(FIX, run)).filter((f) => f.endsWith('.json')).map((f) => ({ run, ...snap(run, f.replace(/\.json$/, '')) })));

const attrs = (s) => ({ address: s.addr, name: s.token.symbol + ' coin', symbol: s.token.symbol, decimals: s.token.decimals, image_url: null, price_usd: s.token.price_usd, total_reserve_in_usd: s.token.total_reserve_in_usd, volume_usd: { h24: String(s.pools.reduce((a, p) => a + (+(p.volume_usd && p.volume_usd.h24) || 0), 0)) } });
const poolData = (p) => ({ relationships: { dex: { data: { id: p.dex } }, base_token: { data: { id: 'solana_' + p.base } }, quote_token: { data: { id: 'solana_' + p.quote } } }, attributes: { address: p.address, name: p.name, base_token_price_usd: p.base_token_price_usd, quote_token_price_usd: p.quote_token_price_usd, base_token_price_native_currency: p.base_token_price_native_currency, quote_token_price_native_currency: p.quote_token_price_native_currency, reserve_in_usd: p.reserve_in_usd, volume_usd: p.volume_usd } });

// A fake CoinGecko client that answers from saved snapshots and records every call.
function fakeGecko(snaps) {
  const calls = [];
  const bySym = new Map(snaps.map((s) => [s.addr, s]));
  const byPool = new Map(snaps.flatMap((s) => s.pools.map((p) => [p.address, s])));
  return {
    calls, hasKey: false,
    async get(p) {
      calls.push(p);
      let m;
      if ((m = p.match(/tokens\/multi\/([^?]+)/))) return { data: m[1].split(',').filter((a) => bySym.has(a)).map((a) => ({ attributes: attrs(bySym.get(a)) })) };
      if ((m = p.match(/tokens\/([1-9A-HJ-NP-Za-km-z]+)\/pools/))) { const s = bySym.get(m[1]); return s ? { data: s.pools.map(poolData) } : { __notFound: true }; }
      if ((m = p.match(/tokens\/([1-9A-HJ-NP-Za-km-z]+)$/))) { const s = bySym.get(m[1]); return s ? { data: { attributes: attrs(s) } } : { __notFound: true }; }
      if ((m = p.match(/pools\/([1-9A-HJ-NP-Za-km-z]+)\/trades/))) { const s = byPool.get(m[1]); return s ? { data: (s.trades[m[1]] || []).map((t) => ({ attributes: t })) } : { __notFound: true }; }
      return { __notFound: true };
    },
  };
}
// A fake Jupiter that returns the live quote saved in the snapshot for the first sale size.
function fakeJup(snaps) {
  const calls = [];
  return { calls, async quote(mint, raw) {
    calls.push([mint, raw]);
    const s = snaps.find((x) => x.addr === mint); const q = s && s.quotes.find((x) => x.out != null);
    if (!q) return { error: 'no-route' };
    return { outUsd: q.out, impactPct: q.impactPct, route: q.route.map((r) => ({ label: r.label, pct: r.pct })), at: Date.parse(s.takenAt) };
  } };
}
const rawOf = (s, q) => String(BigInt(Math.floor(q.amountTokens * 10 ** Math.min(6, s.token.decimals))) * 10n ** BigInt(Math.max(0, s.token.decimals - 6)));
module.exports = { snap, allSnaps, fakeGecko, fakeJup, rawOf, FIX };
