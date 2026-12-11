'use strict';
// Builds spike/results.json + .work/table.md from the two snapshot runs
// (.work/snap = run 1, used for development; .work/snap2 = run 2, fresh tokens, parameters frozen = out-of-sample).
const fs = require('fs');
const path = require('path');
const { run } = require('./evaluate');
const E = require('./lib/estimate');
const W = path.join(__dirname, '..', '.work');
const r1 = run({ dir: path.join(__dirname, 'fixtures', 'run1'), priceMode: 'ref' }).filter((r) => r.errPct != null).map((r) => ({ ...r, run: 1 }));
const r2 = run({ dir: path.join(__dirname, 'fixtures', 'run2'), priceMode: 'ref' }).filter((r) => r.errPct != null).map((r) => ({ ...r, run: 2 }));
const all = r1.concat(r2);
const med = E.median;
const st = (rows) => {
  if (!rows.length) return null;
  const ae = rows.map((r) => Math.abs(r.errPct));
  const big = rows.filter((r) => r.hcJup >= 2);
  const im = rows.filter((r) => r.impJ != null).map((r) => Math.abs(r.impE - r.impJ));
  return {
    n: rows.length, tokens: new Set(rows.map((r) => r.sym)).size,
    medianErrPct: +med(ae).toFixed(2), meanErrPct: +(ae.reduce((a, b) => a + b, 0) / ae.length).toFixed(2),
    p90ErrPct: +ae.slice().sort((a, b) => a - b)[Math.floor(0.9 * (ae.length - 1))].toFixed(2), worstErrPct: +Math.max(...ae).toFixed(2),
    medianHaircutGapPp: +med(rows.map((r) => Math.abs(r.hcEst - r.hcJup))).toFixed(2),
    medianImpactOnlyGapPp: im.length ? +med(im).toFixed(2) : null,
    bigLoss: big.length ? { n: big.length, medianErrPct: +med(big.map((r) => Math.abs(r.errPct))).toFixed(2), worstErrPct: +Math.max(...big.map((r) => Math.abs(r.errPct))).toFixed(2) } : null,
  };
};
const dom = (r) => { const m = {}; for (const x of r.split || []) m[x.kind] = (m[x.kind] || 0) + x.share; return Object.entries(m).sort((a, b) => b[1] - a[1])[0][0]; };
const group = (rows, f) => { const g = {}; for (const r of rows) (g[f(r)] = g[f(r)] || []).push(r); return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, st(v)])); };
const bucket = (r) => (r.hcJup < 1 ? 'Jupiter loss < 1%' : r.hcJup < 5 ? 'Jupiter loss 1-5%' : 'Jupiter loss >= 5%');
const out = {
  generatedAt: new Date().toISOString(), run1_development: st(r1), run2_outOfSample: st(r2), combined: st(all),
  byDominantPoolKind_combined: group(all, dom), byLossBucket_combined: group(all, bucket),
};
fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(out, null, 1));
const row = (r) => `| ${r.sym} | ${r.run} | $${r.size} | ${dom(r)} | ${r.jup.toFixed(2)} | ${r.est.toFixed(2)} | ${r.errPct >= 0 ? '+' : ''}${r.errPct.toFixed(2)}% | ${r.hcJup.toFixed(2)}% | ${r.hcEst.toFixed(2)}% | ${r.jroute.split(',').slice(0, 3).join(' ')} |`;
const md = ['| token | run | sale | est. pool type | Jupiter out $ | our est. $ | error | Jupiter loss | our loss | Jupiter route |', '|---|---|---|---|---|---|---|---|---|---|'].concat(all.map(row)).join('\n');
fs.writeFileSync(path.join(W, 'table.md'), md);
console.log(JSON.stringify(out, null, 1));
