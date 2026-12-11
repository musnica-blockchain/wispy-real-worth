'use strict';
// The same 135 live Jupiter quotes the spike used (44 coins, 11 Dec 2026), run through the app's own pipeline (lib/exit.js).
// Offline: the CoinGecko pool/trade data and the quotes are saved in spike/fixtures.
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyse } = require('../lib/exit');
const { median } = require('../lib/estimate');
const { wantsTrades } = require('../lib/collect');
const { allSnaps } = require('./helpers');

const rows = [];
for (const s of allSnaps()) {
  // the same trades the app fetches (biggest pool + concentrated pools in the top 3), not more
  const top = s.pools.slice().sort((a, b) => +b.reserve_in_usd - +a.reserve_in_usd);
  const keep = new Set(top.filter((p, i) => wantsTrades(p, i)).map((p) => p.address));
  const trades = Object.fromEntries(Object.entries(s.trades).filter(([k]) => keep.has(k)));
  for (const q of s.quotes) {
    if (q.out == null) continue;
    const a = analyse({ addr: s.addr, amount: q.amountTokens, price: +s.token.price_usd, pools: s.pools, trades });
    rows.push({ sym: s.sym, run: s.run, size: q.sizeUsd, ok: a.ok, err: a.ok ? (100 * (a.real - q.out)) / q.out : null, a });
  }
}
const abs = (rs) => rs.filter((r) => r.ok).map((r) => Math.abs(r.err));
const pct = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length * p)];

test('all 135 saved sales get an estimate', () => { assert.equal(rows.length, 135); assert.equal(rows.filter((r) => !r.ok).length, 0); });
test('median miss against live Jupiter is under 2% (target was 10%)', () => { const m = median(abs(rows)); assert.ok(m < 2, 'median ' + m); });
test('out-of-sample run 2 (params frozen before it): median under 2%', () => { const m = median(abs(rows.filter((r) => r.run === 'run2'))); assert.ok(m < 2, 'median ' + m); });
test('90th percentile under 10%, worst under 35% (hidden prop-AMM liquidity, documented)', () => { const a = abs(rows); assert.ok(pct(a, 0.9) < 10, 'p90 ' + pct(a, 0.9)); assert.ok(Math.max(...a) < 35, 'worst ' + Math.max(...a)); });
test('estimates more than 15% off are a floor (Jupiter pays more) or the two documented memecoin price drifts', () => {
  const drift = new Set(['BITPE', 'LOVE']); // fell 10-20% between the CoinGecko read and the quote (spike/RESULTS.md)
  for (const r of rows.filter((x) => x.ok && Math.abs(x.err) > 15)) assert.ok(r.err < 0 || drift.has(r.sym), `${r.sym} ${r.size} err ${r.err}`);
});
test('every estimate respects 0 < real <= shown and its plan is consistent', () => {
  for (const r of rows) {
    const a = r.a;
    assert.ok(a.real > 0 && a.real <= a.shown + 1e-9, r.sym);
    assert.ok(Math.abs(a.feesPct + a.impactPct - a.haircutPct) < 1e-6 || a.haircutPct < a.feesPct, r.sym);
    for (const p of [5, 10, 20]) { const x = a.plan[p]; if (x) assert.ok(x.days >= 1 && (x.chunkedRealUsd == null || x.chunkedRealUsd <= a.shown + 1e-9), r.sym); }
    if (a.plan[5] && a.plan[20]) assert.ok(a.plan[5].days >= a.plan[20].days, r.sym);
  }
});
