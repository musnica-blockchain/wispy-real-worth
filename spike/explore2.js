const { makeClient } = require('./lib/gecko');
const g = makeClient({ diskDir: '/home/helllo/Claude/wispy-real-worth/.work/cache' });
(async () => {
  const l = require('/home/helllo/Claude/wispy-real-worth/.work/pools_list.json');
  const pool = l['/networks/solana/pools?page=1&include=base_token'].find(x=>x.name.startsWith('WBTC / SOL')&&x.dex==='orca');
  const addr = pool.id.replace('solana_','');
  const p = await g.get('/networks/solana/pools/'+addr);
  console.log(JSON.stringify(p.data.attributes).slice(0,1800));
  const t = await g.get('/networks/solana/pools/'+addr+'/trades');
  console.log(t.data.length, JSON.stringify(t.data[0]).slice(0,900));
  console.log(JSON.stringify(t.data.slice(0,6).map(d=>[d.attributes.kind,d.attributes.volume_in_usd,d.attributes.price_from_in_usd,d.attributes.price_to_in_usd,d.attributes.block_timestamp])));
})().catch(e => console.log('ERR', e.message));
