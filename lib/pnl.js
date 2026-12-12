'use strict';
// CoinGecko wallet PnL (Analyst plan and up): what the wallet paid for each coin it holds, from the wallet's own trades.
//   GET /onchain/wallets/{address}/pnl?networks=solana   (docs.coingecko.com, "PnL by Wallet Address")
// Shown as "bought for / shown / real worth". Off for the public tier and for plans that do not include it: the caller gets null.
// Who may be looked up: PNL_WALLETS=samples (default: only the public sample wallets), all, or off. A trading history is more
// personal than a balance, so "all" is a deliberate switch.
const { isSample } = require('./samples');
const { chainOf, EVM_NETWORKS_QUERY, EVM_NETWORK_SET } = require('./networks');
const num = (x) => { const n = +x; return Number.isFinite(n) ? n : null; };

function pnlAllowed(address, env = process.env) {
  const mode = (env.PNL_WALLETS || 'samples').toLowerCase();
  return mode === 'all' || (mode === 'samples' && isSample(address));
}

// -> Map(key -> { avgBuyUsd, buyUsd, sellUsd, buys, sells, realizedUsd, unrealizedUsd }) or null when unavailable.
// Key is `mint` on Solana and `${network}:${address.toLowerCase()}` on EVM (so multi-chain holdings never collide).
async function walletPnl(gt, address, env = process.env) {
  if (!gt.hasKey || gt.isPublic || gt.isDemo || !pnlAllowed(address, env)) return null;
  const isEvm = chainOf(address) === 'evm';
  const networks = isEvm ? EVM_NETWORKS_QUERY : 'solana';
  let res;
  try { res = await gt.get('/wallets/' + address + '/pnl?networks=' + networks + '&per_page=300&sort=total_buy_usd_desc'); } catch (e) { return null; }
  const stats = res && res.data && res.data.attributes && res.data.attributes.token_stats;
  if (!Array.isArray(stats)) return null;
  const m = new Map();
  for (const s of stats) {
    if (!s || !s.address) continue;
    const avg = num(s.average_buy_price_usd);
    const entry = { avgBuyUsd: avg, buyUsd: num(s.total_buy_usd), sellUsd: num(s.total_sell_usd), buys: s.total_buy_count || 0, sells: s.total_sell_count || 0, realizedUsd: num(s.realized_pnl_usd), unrealizedUsd: num(s.unrealized_pnl_usd) };
    if (isEvm) {
      if (s.network && !EVM_NETWORK_SET.has(s.network)) continue;
      const net = s.network || 'eth';
      m.set(net + ':' + s.address.toLowerCase(), { network: net, ...entry });
    } else {
      if (s.network && s.network !== 'solana') continue;
      m.set(s.address, entry);
    }
  }
  return m;
}
module.exports = { walletPnl, pnlAllowed };
