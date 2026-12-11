'use strict';
// Compacts the raw snapshots (.work/snap, .work/snap2) into committed fixtures (spike/fixtures/run1, run2):
// only the fields the estimator reads. Public market data only, no secrets.
const fs = require('fs');
const path = require('path');
const W = path.join(__dirname, '..', '.work');
const trim = (s) => ({
  sym: s.sym, addr: s.addr, takenAt: s.takenAt,
  token: { address: s.token.address, symbol: s.token.symbol, decimals: s.token.decimals, price_usd: s.token.price_usd, total_reserve_in_usd: s.token.total_reserve_in_usd },
  pools: s.pools.map((p) => ({ address: p.address, dex: p.dex, base: p.base, quote: p.quote, name: p.name,
    base_token_price_usd: p.base_token_price_usd, quote_token_price_usd: p.quote_token_price_usd,
    base_token_price_native_currency: p.base_token_price_native_currency, quote_token_price_native_currency: p.quote_token_price_native_currency,
    reserve_in_usd: p.reserve_in_usd, volume_usd: { h24: p.volume_usd && p.volume_usd.h24 } })),
  trades: Object.fromEntries(Object.entries(s.trades).map(([k, v]) => [k, v.map((t) => ({ block_timestamp: t.block_timestamp, kind: t.kind,
    from_token_address: t.from_token_address, to_token_address: t.to_token_address, price_from_in_usd: t.price_from_in_usd, price_to_in_usd: t.price_to_in_usd,
    volume_in_usd: t.volume_in_usd, is_anomalous: t.is_anomalous }))])),
  T: s.T, sizes: s.sizes, quotes: s.quotes, probe: s.probe,
});
for (const [src, dst] of [['snap', 'run1'], ['snap2', 'run2']]) {
  const out = path.join(__dirname, 'fixtures', dst);
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(path.join(W, src)).filter((x) => x.endsWith('.json'))) {
    const s = JSON.parse(fs.readFileSync(path.join(W, src, f), 'utf8'));
    if (!s.quotes.some((q) => q.out != null)) continue; // tokens Jupiter could not route are not test sales
    fs.writeFileSync(path.join(out, f), JSON.stringify(trim(s)));
  }
}
console.log('fixtures written');
