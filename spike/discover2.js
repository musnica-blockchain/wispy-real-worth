'use strict';
// Pick a fresh, unseen token set for the out-of-sample run: stratified by pool type, chosen by hash of the address (no cherry-picking).
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const { makeClient } = require('./lib/gecko'); const E = require('./lib/estimate');
const ROOT = path.resolve(__dirname, '..');
const g = makeClient({ diskDir: '', minGapMs: 4500, backoffMs: 15000 });
const used = new Set(fs.readdirSync(path.join(ROOT, '.work/snap')).map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, '.work/snap', f))).addr));
(async () => {
  const cand = new Map();
  for (const u of ['/networks/solana/pools?page=1', '/networks/solana/pools?page=2', '/networks/solana/pools?page=3', '/networks/solana/trending_pools?duration=6h', '/networks/solana/trending_pools?duration=1h', '/networks/solana/new_pools?page=2', '/networks/solana/pools?page=4']) {
    let r; try { r = await g.get(u + (u.includes('?') ? '&' : '?') + 'include=base_token'); } catch (e) { console.log('skip', u, e.message); continue; }
    for (const d of r.data || []) {
      const base = d.relationships.base_token.data.id.replace('solana_', ''); const quote = d.relationships.quote_token.data.id.replace('solana_', '');
      if (used.has(base) || !E.MAJOR_QUOTES.has(quote) || E.STABLES.has(base) || base === E.SOL) continue;
      const name = d.attributes.name.split(' / ')[0];
      const c = cand.get(base) || { addr: base, sym: name, dexes: new Set(), liq: 0 };
      c.dexes.add(d.relationships.dex.data.id); c.liq += +d.attributes.reserve_in_usd || 0; cand.set(base, c);
    }
  }
  const all = [...cand.values()].filter((c) => c.liq >= 1000 && c.liq < 5e8);
  const cat = (c) => (c.dexes.has('pump-fun') && c.dexes.size === 1 ? 'curve' : [...c.dexes].some((d) => d === 'orca' || d === 'raydium-clmm') ? 'clmm' : [...c.dexes].some((d) => d.startsWith('meteora')) ? 'dlmm' : 'cp');
  const h = (c) => crypto.createHash('sha1').update(c.addr).digest('hex');
  const quota = { curve: 3, clmm: 4, dlmm: 3, cp: 6 }; const out = {}; const chosen = [];
  for (const k of Object.keys(quota)) {
    const pool = all.filter((c) => cat(c) === k).sort((a, b) => (h(a) < h(b) ? -1 : 1)).slice(0, quota[k]);
    for (const c of pool) { out[c.sym.replace(/[^A-Za-z0-9]/g, '') || c.addr.slice(0, 5)] = c.addr; chosen.push(k + ' ' + c.sym + ' ' + Math.round(c.liq)); }
  }
  fs.writeFileSync(path.join(ROOT, '.work/tokens2.json'), JSON.stringify(out, null, 1));
  console.log(chosen.join('\n')); console.log('candidates', all.length);
})();
