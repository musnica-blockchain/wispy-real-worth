'use strict';
// Records REAL answers of the real handlers (live CoinGecko, Solana RPC and Jupiter) for the public sample wallets (lib/samples.js)
// into public/samples/<address>.json. The app shows them instantly when someone clicks a sample (labelled "recorded"), the README
// screenshots and the browser tests use them, and none of that needs API quota. Slow on the public CoinGecko tier (minutes per
// wallet); fast with a key.   node scripts/record.js [sample id or address ...]   (default: all samples)
const fs = require('fs');
const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch (e) { /* optional */ }
const { makeHandlers } = require('../lib/handlers');
const { SAMPLES } = require('../lib/samples');
const out = path.join(__dirname, '..', 'public', 'samples');

async function record(h, s) {
  const w = await h.wallet(s.address, 'rec');
  if (w.status !== 200) throw new Error('wallet ' + s.id + ': ' + JSON.stringify(w.body));
  const tokens = {};
  const queue = w.body.holdings.filter((x) => x.check);
  console.log(s.id, w.body.holdings.length, 'holdings,', queue.length, 'to check');
  let i = 0;
  await Promise.all([0, 1].map(async () => {
    while (i < queue.length) {
      const x = queue[i++]; const t0 = Date.now();
      const o = { amount: String(x.amount), vbytes: x.feeVbytes ? String(x.feeVbytes) : '' };
      let r = await h.token(x.mint, x.raw, x.decimals, 'rec', x.network || 'solana', o);
      if (r.status !== 200) r = await h.token(x.mint, x.raw, x.decimals, 'rec', x.network || 'solana', o); // one more try
      tokens[x.mint] = r.status === 200 ? r.body : { __error: 'recording failed: ' + r.status };
      console.log(s.id, x.symbol, r.status, ((Date.now() - t0) / 1000).toFixed(0) + 's', r.body.ok ? Math.round(r.body.real) + ' / ' + Math.round(r.body.shown) : r.body.reason || r.body.error);
    }
  }));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, s.address + '.json'), JSON.stringify({ address: s.address, id: s.id, label: s.label, recordedAt: w.body.fetchedAt, wallet: w.body, tokens }));
  console.log(s.id, 'saved');
}

(async () => {
  const want = process.argv.slice(2);
  const list = want.length ? SAMPLES.filter((s) => want.includes(s.id) || want.includes(s.address)) : SAMPLES;
  const h = makeHandlers({ walletsPerMinute: 1e6, tokensPerMinute: 1e6 });
  for (const s of list) await record(h, s);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(SAMPLES.map(({ id, label, note, address, source }) => ({ id, label, note, address, source }))));
  console.log('done');
})().catch((e) => { console.error(e); process.exit(1); });
