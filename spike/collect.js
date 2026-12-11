'use strict';
// Snapshot collector: per token, CoinGecko on-chain data (pools, trades) + live Jupiter quotes taken within seconds.
// Gecko calls paced by lib/gecko.js (public API 2.3 s gap), Jupiter <= 1 request/s. Output: .work/snap/<symbol>.json
const fs = require('fs');
const path = require('path');
const { makeClient } = require('./lib/gecko');
const ROOT = path.resolve(__dirname, '..');
const SNAP = path.join(ROOT, '.work', process.env.SNAP_DIR || 'snap');
fs.mkdirSync(SNAP, { recursive: true });
const g = makeClient({ diskDir: '', minGapMs: 3500, backoffMs: 10000 }); // no disk cache: snapshot must be live
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const disc = require(path.join(ROOT, '.work', 'discovered.json'));
const known = {
  SOL: 'So11111111111111111111111111111111111111112',
  JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  RAY: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  JTO: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
  ORCA: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
  PYTH: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  POPCAT: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
  FARTCOIN: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump',
  TRUMP: '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN',
  MEW: 'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5',
};
const pick = ['WBTC', 'Punch', 'CATE', 'CLAUDIA', 'STONK', 'ETCHY', 'SPCX', 'bob', 'FUNNY', 'BITPE', 'ABR', 'CoT', 'TOWN', 'TWO', 'Poppy', 'PENGUIN', 'ape', 'LOVE', 'DERP', 'Nuanju', '1b'];
let tokens = Object.assign({}, known);
for (const n of pick) if (disc[n]) tokens[n] = disc[n];
if (process.env.TOKENS_FILE) tokens = JSON.parse(fs.readFileSync(process.env.TOKENS_FILE, 'utf8'));

let lastJ = 0;
async function jup(mint, amountRaw) {
  const wait = lastJ + 1100 - Date.now(); if (wait > 0) await sleep(wait); lastJ = Date.now();
  const u = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${mint}&outputMint=${USDC}&amount=${amountRaw}&slippageBps=50`;
  for (let a = 0; a < 3; a++) {
    const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
    if (r.status === 429) { await sleep(4000 * (a + 1)); continue; }
    if (!r.ok) return { error: r.status + ' ' + (await r.text()).slice(0, 120) };
    const j = await r.json();
    return { out: +j.outAmount / 1e6, impactPct: +j.priceImpactPct * 100, usdValue: +j.swapUsdValue || null,
      route: (j.routePlan || []).map((x) => ({ label: x.swapInfo.label, pct: x.percent, amm: x.swapInfo.ammKey })), time: Date.now() };
  }
  return { error: 'rate limited' };
}

(async () => {
  const only = process.argv[2] ? process.argv[2].split(',') : null;
  const syms = Object.keys(tokens).filter((s) => !only || only.includes(s));
  for (const sym of syms) {
    const file = path.join(SNAP, sym + '.json');
    if (fs.existsSync(file) && !only) continue;
    const addr = tokens[sym];
    try {
      const tk = await g.get('/networks/solana/tokens/' + addr);
      if (tk.__notFound) { console.log(sym, 'token not found'); continue; }
      const ta = tk.data.attributes;
      const pl = await g.get('/networks/solana/tokens/' + addr + '/pools?page=1');
      const pools = (pl.data || []).map((d) => ({ dex: d.relationships.dex.data.id, quote: d.relationships.quote_token.data.id.replace('solana_', ''), base: d.relationships.base_token.data.id.replace('solana_', ''), ...d.attributes }));
      // keep pools where our token is the base or quote
      const mine = pools.filter((p) => p.base === addr || p.quote === addr).sort((a, b) => +b.reserve_in_usd - +a.reserve_in_usd);
      const T = mine.reduce((s, p) => s + (+p.reserve_in_usd || 0), 0);
      const price = +ta.price_usd; const dec = +ta.decimals;
      const s3 = Math.min(Math.max(0.04 * T, 20), 100000);
      const sizes = [s3 / 25, s3 / 5, s3].map((x) => (x < 100 ? Math.round(x * 10) / 10 : Math.round(x)));
      const quotes = [];
      for (const sUsd of sizes) {
        const amt = BigInt(Math.floor((sUsd / price) * 10 ** dec));
        if (amt <= 0n) continue;
        const q = await jup(addr, amt.toString());
        quotes.push({ sizeUsd: sUsd, amountTokens: Number(amt) / 10 ** dec, price, ...q });
      }
      const probeUsd = 3; const pa = BigInt(Math.floor((probeUsd / price) * 10 ** dec));
      const probe = pa > 0n ? await jup(addr, pa.toString()) : null;
      const trades = {}; // fetched AFTER the quotes so pool prices and quotes are as close in time as possible
      for (const p of mine.slice(0, 3)) {
        const t = await g.get('/networks/solana/pools/' + p.address + '/trades');
        trades[p.address] = (t.data || []).map((d) => d.attributes);
      }
      fs.writeFileSync(file, JSON.stringify({ sym, addr, takenAt: new Date().toISOString(), token: ta, pools: mine, trades, T, sizes, quotes, probe: probe && { sizeUsd: probeUsd, price, ...probe } }));
      console.log(sym, 'pools', mine.length, 'T', Math.round(T), 'dex', [...new Set(mine.map((p) => p.dex))].join(','), 'quotes', quotes.map((q) => (q.out != null ? (100 * (1 - q.out / q.sizeUsd)).toFixed(2) + '%' : 'ERR')).join(' '));
    } catch (e) { console.log(sym, 'ERROR', e.message); }
  }
  console.log('gecko', JSON.stringify(g.stats));
})();
