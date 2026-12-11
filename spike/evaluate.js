'use strict';
// Compare the estimator with the live Jupiter quotes stored in .work/snap. Usage: node evaluate.js [--verbose] [--prior clmm,dlmm] [--fee f]
const fs = require('fs'); const path = require('path');
const E = require('./lib/estimate');
const SNAP = process.env.SNAP_DIR ? path.resolve(process.env.SNAP_DIR) : path.join(__dirname, '..', '.work', 'snap');
const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const pa = args.includes('--prior') ? args[args.indexOf('--prior') + 1].split(',').map(Number) : null;
const split = (sym) => ([...sym].reduce((s, c) => s + c.charCodeAt(0), 0) % 2 === 0 ? 'dev' : 'holdout');

function run(opts = {}) {
  const rows = [];
  const dir = opts.dir || SNAP;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const ups = E.usablePools(s.addr, s.pools);
    const fits = {};
    for (const p of ups) if ((p.kind === 'clmm' || p.kind === 'dlmm') && s.trades[p.addr]) fits[p.addr] = E.fitDepth(s.trades[p.addr], s.addr, E.DEFAULT_FEE[p.kind]);
    const feeFit = {};
    if (opts.fitFee !== false) for (const p of ups) if (s.trades[p.addr]) { const r = E.fitFee(s.trades[p.addr], s.addr, p.reserve / 2); if (r) feeFit[p.addr] = r.fee; }
    const ctx = Object.assign({ fits, prior: opts.prior || { clmm: 1, dlmm: 1 }, refPrice: +s.token.price_usd, priceMode: opts.priceMode || 'pool',
      feeOf: (p) => (feeFit[p.addr] != null ? feeFit[p.addr] : E.DEFAULT_FEE[p.kind]) }, opts.ctx || {});
    const pr = s.probe && s.probe.out != null ? s.probe : null;
    const probeEst = pr ? E.estimateSale(s.addr, s.pools, pr.sizeUsd / pr.price, ctx) : null;
    for (const q of s.quotes) {
      if (q.out == null) { rows.push({ sym: s.sym, err: 'quote failed: ' + q.error }); continue; }
      const est = E.estimateSale(s.addr, s.pools, q.amountTokens, ctx);
      if (!est) { rows.push({ sym: s.sym, size: q.sizeUsd, err: 'no usable pools' }); continue; }
      const shown = q.amountTokens * +s.token.price_usd;
      rows.push({ sym: s.sym, set: split(s.sym), size: q.sizeUsd, jup: q.out, est: est.outUsd, shown,
        errPct: (100 * (est.outUsd - q.out)) / q.out, hcJup: (100 * (1 - q.out / shown)), hcEst: (100 * (1 - est.outUsd / shown)),
        impJ: pr && probeEst ? (100 * (1 - q.out / shown)) - (100 * (1 - pr.out / pr.sizeUsd)) : null,
        impE: pr && probeEst ? (100 * (1 - est.outUsd / shown)) - (100 * (1 - probeEst.outUsd / (pr.sizeUsd / pr.price * +s.token.price_usd))) : null,
        kinds: [...new Set(est.split.map((x) => x.kind))].join('+'), jroute: q.route.map((r) => r.label.replace(/ /g, '') + r.pct).join(','), split: est.split });
    }
  }
  return rows;
}
const med = (a) => E.median(a);
function summarize(rows, label) {
  const ok = rows.filter((r) => r.errPct != null);
  const ae = ok.map((r) => Math.abs(r.errPct));
  const he = ok.map((r) => Math.abs(r.hcEst - r.hcJup));
  const big = ok.filter((r) => r.hcJup >= 2);
  const bigLine = big.length ? ` | sales losing >=2% (Jupiter): n=${big.length} median|err|=${med(big.map((r) => Math.abs(r.errPct))).toFixed(2)}% worst=${Math.max(...big.map((r) => Math.abs(r.errPct))).toFixed(2)}%` : '';
  const im = ok.filter((r) => r.impJ != null).map((r) => Math.abs(r.impE - r.impJ));
  console.log(`${label}: n=${ok.length} median|err|=${med(ae).toFixed(2)}% mean=${(ae.reduce((a, b) => a + b, 0) / ae.length).toFixed(2)}% worst=${Math.max(...ae).toFixed(2)}% | haircut gap median=${med(he).toFixed(2)}pp worst=${Math.max(...he).toFixed(2)}pp | impact-only gap (vs $3 probe) median=${med(im).toFixed(2)}pp worst=${Math.max(...im).toFixed(2)}pp${bigLine}`);
}
if (require.main === module) {
  const rows = run({ prior: pa ? { clmm: pa[0], dlmm: pa[1] } : null, priceMode: args.includes('--pool') ? 'pool' : 'ref' });
  if (args.includes('--json')) fs.writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify(rows.map((r) => ({ ...r, split: undefined })), null, 1));
  if (verbose) for (const r of rows) console.log(r.err ? `${r.sym} ${r.err}` : `${r.sym.padEnd(9)} ${String(r.size).padStart(6)} jup=${r.jup.toFixed(1).padStart(9)} est=${r.est.toFixed(1).padStart(9)} err=${r.errPct.toFixed(2).padStart(7)}% hcJ=${r.hcJup.toFixed(2)} hcE=${r.hcEst.toFixed(2)} ${r.set} [${r.kinds}] J:${r.jroute.slice(0, 60)}`);
  summarize(rows, 'ALL'); summarize(rows.filter((r) => r.set === 'dev'), 'DEV'); summarize(rows.filter((r) => r.set === 'holdout'), 'HOLDOUT');
}
module.exports = { run, summarize };
