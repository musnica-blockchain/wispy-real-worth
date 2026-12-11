'use strict';
// Records REAL answers of the real handlers (live CoinGecko, Solana RPC and Jupiter) for a public wallet into test/fixtures/demo/,
// so the README screenshots show real data without needing API quota. Slow on the public CoinGecko tier (about 5 minutes); fast with a key.
//   node scripts/record.js [wallet-address]
const fs = require('fs');
const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch (e) { /* optional */ }
const { makeHandlers } = require('../lib/handlers');
const out = path.join(__dirname, '..', 'test', 'fixtures', 'demo');
const address = process.argv[2] || 'GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ';

(async () => {
  const h = makeHandlers({ walletsPerMinute: 1e6, tokensPerMinute: 1e6 });
  const w = await h.wallet(address, 'rec');
  if (w.status !== 200) throw new Error('wallet: ' + JSON.stringify(w.body));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'wallet.json'), JSON.stringify(w.body));
  console.log('wallet', w.body.holdings.length, 'holdings,', w.body.holdings.filter((x) => x.check).length, 'to check');
  const tokens = {};
  const queue = w.body.holdings.filter((x) => x.check);
  let i = 0;
  await Promise.all([0, 1].map(async () => {
    while (i < queue.length) {
      const x = queue[i++];
      const t0 = Date.now();
      const r = await h.token(x.mint, x.raw, x.decimals, 'rec');
      tokens[x.mint] = r.status === 200 ? r.body : { error: 'recording failed: ' + r.status };
      console.log(x.symbol, r.status, ((Date.now() - t0) / 1000).toFixed(0) + 's', r.body.ok ? Math.round(r.body.real) + ' / ' + Math.round(r.body.shown) : r.body.reason || r.body.error);
      fs.writeFileSync(path.join(out, 'tokens.json'), JSON.stringify(tokens));
    }
  }));
  console.log('done');
})().catch((e) => { console.error(e); process.exit(1); });
