'use strict';
// Live smoke test against the real APIs (<= 45 CoinGecko requests in total, plus one exchange-tickers call per coin): reads a real wallet from Solana, then runs the
// whole pipeline (price, pools, trades, estimate, live Jupiter proof) for three real holdings.
// Uses COINGECKO_API_KEY if set, otherwise the free public API (spaced out, slow).
//   npm run smoke                   local code against the real APIs (reads .env or the environment)
//   npm run smoke -- --url https://X   the DEPLOYED site: /api/wallet + /api/token on it (the key stays on the server)
//   --require-key                   fail unless COINGECKO_API_KEY is set and the pro host answered
const fs = require('fs');
const path = require('path');
try { for (const l of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env) && m[2]) process.env[m[1]] = m[2]; } } catch (e) { /* optional */ }
const { makeClient } = require('../lib/gecko');
const { makeRpc, SOL_MINT } = require('../lib/solana');
const { makeJupiter } = require('../lib/jupiter');
const { makeHandlers } = require('../lib/handlers');
const { makeCex } = require('../lib/cex');
const { makeFees } = require('../lib/fees');

const VAULT = 'GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ'; // public program-owned vault (not a person)
const HOLDINGS = [ // a small made-up basket of REAL coins, about $500-$1000 each, so the run is cheap and repeatable
  { label: 'SOL', mint: SOL_MINT, ui: 10, decimals: 9 },
  { label: 'JUP', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', ui: 5000, decimals: 6 },
  { label: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', ui: 500000000, decimals: 5 },
];
// Exchange order books and network fees: a big SOL holding of a public exchange wallet (Binance), and one EVM coin of the ENS DAO treasury.
const BINANCE_SOL = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const ENS_COIN = { label: 'ENS', mint: '0xc18360217d8f7ab5e7c516566761ea12ce7f9d72', raw: '8704326596646019731884049', decimals: 18, network: 'eth' };
const raw = (h) => String(BigInt(Math.round(h.ui)) * 10n ** BigInt(h.decimals));
const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const urlArg = (() => { const i = argv.indexOf('--url'); return i >= 0 ? String(argv[i + 1] || '').replace(/\/$/, '') : ''; })();
const usd = (n) => '$' + Math.round(n).toLocaleString('en-US');

// The new fields: exchange venues, network fee, consistent numbers. proofNeeded = Solana (Jupiter source), EVM has none.
async function checkRoute(label, get, { proofNeeded }) {
  const t0 = Date.now();
  const r = await get();
  const b = r.body;
  const ok = r.status === 200 && b.ok && b.real >= 0 && b.real <= b.shown && b.venues && b.cex && b.cex.exchanges.length > 0 && b.cex.depthUsd > 0 && b.venues.cexUsd > 0
    && b.networkFee && b.networkFee.perTxUsd > 0 && b.networkFee.nowUsd > 0 && Math.abs(b.feesPct + b.impactPct - b.haircutPct) < 1e-6 && b.plan && b.plan[20]
    && (!proofNeeded || (b.proof && b.proof.source === 'jupiter' && b.proof.status === 'ok'));
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + label.padEnd(5) + ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + ' s  ' + (ok
    ? 'shown ' + usd(b.shown) + ' -> real ' + usd(b.real) + ' (-' + b.haircutPct.toFixed(1) + '%), exchanges ' + usd(b.venues.cexUsd) + ' of the sale (book depth ' + usd(b.cex.depthUsd) + '), pools ' + usd(b.venues.dexUsd) + ', network fee ' + (b.networkFee.nowUsd < 1 ? '$' + b.networkFee.nowUsd.toFixed(4) : usd(b.networkFee.nowUsd)) + ', exit ' + b.plan[20].days + ' d at 20%'
    : r.status + ' ok=' + b.ok + ' ' + JSON.stringify({ venues: b.venues, cex: b.cex && b.cex.depthUsd, fee: b.networkFee, proof: b.proof }) + ' ' + (b.error || b.reason || '')));
  return ok;
}

async function check(label, get) {
  const t0 = Date.now();
  const r = await get();
  const b = r.body;
  const ok = r.status === 200 && b.ok && b.real > 0 && b.real <= b.shown && b.proof && b.proof.status === 'ok' && Number.isFinite(b.proof.errPct) && b.plan && b.plan[10];
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + label.padEnd(5) + ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + ' s  ' + (ok
    ? 'shown ' + usd(b.shown) + ' -> real ' + usd(b.real) + ' (-' + b.haircutPct.toFixed(1) + '%), exit ' + b.plan[10].days + ' d at 10% of ' + (b.volume7 ? '7-day avg volume ' + usd(b.volume7) : '24 h volume (no OHLCV history)') + ', Jupiter ' + usd(b.proof.jupiterUsd) + ', our miss ' + b.proof.errPct.toFixed(1) + '%'
    : r.status + ' ok=' + b.ok + ' proof=' + JSON.stringify(b.proof) + ' ' + (b.error || b.reason || '')));
  return ok;
}

(async () => {
  let failed = 0;
  if (urlArg) {
    for (const h of HOLDINGS) {
      const ok = await check(h.label, async () => { const x = await fetch(urlArg + '/api/token?mint=' + h.mint + '&raw=' + raw(h) + '&decimals=' + h.decimals, { signal: AbortSignal.timeout(90000) }); return { status: x.status, body: await x.json() }; });
      if (!ok) failed++;
    }
    const sol = await fetch(urlArg + '/api/wallet?address=' + BINANCE_SOL, { signal: AbortSignal.timeout(90000) }).then((x) => x.json()).then((x) => (x.holdings || []).find((y) => y.mint === SOL_MINT));
    if (!sol || !(await checkRoute('SOL', async () => { const x = await fetch(urlArg + '/api/token?mint=' + SOL_MINT + '&raw=' + sol.raw + '&decimals=9', { signal: AbortSignal.timeout(90000) }); return { status: x.status, body: await x.json() }; }, { proofNeeded: true }))) failed++;
    if (!(await checkRoute('ENS', async () => { const x = await fetch(urlArg + '/api/token?network=eth&mint=' + ENS_COIN.mint + '&raw=' + ENS_COIN.raw + '&decimals=18', { signal: AbortSignal.timeout(90000) }); return { status: x.status, body: await x.json() }; }, { proofNeeded: false }))) failed++;
    const w = await fetch(urlArg + '/api/wallet?address=' + VAULT, { signal: AbortSignal.timeout(90000) });
    const wb = await w.json();
    const wok = w.status === 200 && wb.holdings && wb.holdings.length > 0;
    if (!wok) failed++;
    console.log((wok ? 'PASS' : 'FAIL') + '  wallet ' + (wok ? wb.holdings.length + ' priced holdings' : w.status + ' ' + JSON.stringify(wb)));
    process.exit(failed ? 1 : 0);
  }
  const gt = makeClient({ diskDir: '' });
  const realRpc = makeRpc();
  const safeRpc = (() => { try { return new URL(realRpc.url).origin + '/...'; } catch (e) { return '(invalid url)'; } })();
  console.log('CoinGecko:', gt.base, gt.hasKey ? '(key' + (gt.isPublic ? ', NOT sent: public host)' : gt.isDemo ? ', demo header sent)' : ', pro header sent)') : '(no key, public rate limit)', '| RPC:', safeRpc);
  if (flag('require-key') && (!gt.hasKey || gt.isPublic)) { console.log('FAIL  --require-key needs COINGECKO_API_KEY and a pro COINGECKO_BASE'); process.exit(1); }
  // 1. the real Solana RPC read of a real wallet
  const bal = await realRpc.balances(VAULT);
  const rok = bal.accounts > 0 && bal.tokens.length > 0 && bal.tokens.some((t) => t.mint === SOL_MINT);
  if (!rok) failed++;
  console.log((rok ? 'PASS' : 'FAIL') + '  Solana RPC: ' + bal.accounts + ' token accounts, ' + bal.tokens.length + ' coins in the public vault');
  // 2. the whole pipeline for three real holdings (the RPC is stubbed with the basket so the run costs about 15 CoinGecko calls)
  const h = makeHandlers({ gt, jup: makeJupiter(), cex: makeCex({ gt }), fees: makeFees({ gt }), rpc: { balances: async () => ({ accounts: 3, tokens: HOLDINGS.map((x) => ({ mint: x.mint, raw: raw(x), decimals: x.decimals })) }) } });
  const w = await h.wallet(VAULT, 'smoke');
  const wok = w.status === 200 && w.body.holdings.length === 3 && w.body.holdings.every((x) => x.price > 0 && x.shown > 0 && x.check);
  if (!wok) failed++;
  console.log((wok ? 'PASS' : 'FAIL') + '  wallet pricing: ' + (w.status === 200 ? w.body.holdings.map((x) => x.symbol + ' ' + usd(x.shown)).join(', ') : JSON.stringify(w.body)));
  for (const x of HOLDINGS) { if (!(await check(x.label, () => h.token(x.mint, raw(x), x.decimals, 'smoke')))) failed++; }
  // 3. exchange order books + network fees: the SOL of the Binance wallet (the case that looked absurd on pools alone) and one EVM coin
  const bsol = (await realRpc.balances(BINANCE_SOL)).tokens.find((t) => t.mint === SOL_MINT);
  if (!bsol || !(await checkRoute('SOL', () => h.token(SOL_MINT, bsol.raw, 9, 'smoke2'), { proofNeeded: true }))) failed++;
  if (!(await checkRoute('ENS', () => h.token(ENS_COIN.mint, ENS_COIN.raw, ENS_COIN.decimals, 'smoke3', ENS_COIN.network), { proofNeeded: false }))) failed++;
  console.log('CoinGecko requests used: ' + gt.stats.requests + ' (' + gt.stats.rateLimited + ' answered 429 and were retried)' + (gt.stats.requests <= 45 ? '' : '  (OVER 45!)'));
  if (gt.stats.requests > 45) failed++;
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('SMOKE FAILED:', e.message); process.exit(1); });
