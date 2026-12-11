'use strict';
// Gathers what the estimate needs for ONE coin, in the order that keeps the price and the live quote close in time:
// coin + pools from CoinGecko, then the Jupiter quote for the same sale, then the recent trades of the top pools.
const { ADDRESS } = require('./solana');
const { poolKind } = require('./estimate');

const pick = (d) => ({ dex: d.relationships.dex.data.id, quote: d.relationships.quote_token.data.id.replace('solana_', ''), base: d.relationships.base_token.data.id.replace('solana_', ''), ...d.attributes });

// Trades are only needed for the biggest pool (fee) and for concentrated-liquidity pools in the top 3 (depth fit).
// On the 135 saved sales this gives the same accuracy as fetching all top 3 and saves about one call in three.
const wantsTrades = (p, i) => i === 0 || (i < 3 && ['clmm', 'dlmm'].includes(poolKind(p.dex)));

async function collectToken(mint, { gt, jup, raw, withQuote = true, withPools = true, token = null }) {
  const out = { token: null, pools: [], trades: {}, quote: null, errors: {} };
  if (token) out.token = token; // already read a moment ago by the wallet look-up (price from the same snapshot)
  else {
    const tk = await gt.get('/networks/solana/tokens/' + mint);
    if (!tk.__notFound && tk.data) out.token = tk.data.attributes;
  }
  if (out.token && withPools) {
    try {
      const pl = await gt.get('/networks/solana/tokens/' + mint + '/pools?page=1');
      out.pools = ((pl.data) || []).map(pick).filter((p) => p.base === mint || p.quote === mint).sort((a, b) => +b.reserve_in_usd - +a.reserve_in_usd);
    } catch (e) { out.errors.pools = e.message; }
  }
  if (withQuote && jup && raw) out.quote = await jup.quote(mint, raw);
  for (const [i, p] of out.pools.entries()) {
    if (!wantsTrades(p, i)) continue;
    try {
      const t = await gt.get('/networks/solana/pools/' + p.address + '/trades');
      out.trades[p.address] = ((t.data) || []).map((d) => d.attributes);
    } catch (e) { out.errors.trades = e.message; }
  }
  return out;
}

const isAddress = (a) => typeof a === 'string' && ADDRESS.test(a);
module.exports = { collectToken, isAddress, wantsTrades };
