const { makeClient } = require('./lib/gecko');
const g = makeClient({ diskDir: '/home/helllo/Claude/wispy-real-worth/.work/cache' });
(async () => {
  const out = {};
  for (const p of ['/networks/solana/pools?page=1&include=base_token', '/networks/solana/trending_pools?duration=24h&include=base_token', '/networks/solana/new_pools?page=1&include=base_token']) {
    const r = await g.get(p);
    out[p] = (r.data || []).map(d => ({ id: d.id, name: d.attributes.name, dex: d.relationships.dex.data.id, liq: Math.round(+d.attributes.reserve_in_usd), vol24: Math.round(+d.attributes.volume_usd.h24), base: d.relationships.base_token.data.id.replace('solana_', '') }));
  }
  require('fs').writeFileSync('../.work/pools_list.json', JSON.stringify(out, null, 1));
  for (const k in out) { console.log(k, out[k].length); out[k].slice(0, 20).forEach(x => console.log(' ', x.name, x.dex, x.liq, x.vol24, x.base.slice(0, 6))); }
  console.log(g.stats);
})().catch(e => { console.log('ERR', e.message); });
