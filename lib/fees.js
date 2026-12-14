'use strict';
// Network (gas) cost of ONE transaction in USD, per network. Pool trading fees are already in estimate.js; this is what the chain charges.
//  Solana: 5000 lamports per signature (the base fee, fixed by the protocol) + SOL_PRIORITY_LAMPORTS of priority fee. A swap is one signature.
//   Priority fee: a typical "medium" setting is 100 micro-lamports per compute unit; a Jupiter swap uses up to ~200,000 compute units
//   -> 20,000 lamports. Recent fees measured at the Jupiter program on 12 Dec 2026 were 0 at the median and the 90th percentile, so this errs high (and is tiny: ~$0.001).
//  EVM: live eth_gasPrice from a public RPC x gas used. A DEX swap uses ~180,000 gas (Uniswap V2/V3 swaps are 120-200k), a first-time token approval
//   ~50,000, an ERC-20 transfer ~65,000, a native transfer 21,000 (fixed by the protocol). Native coin price = CoinGecko price of the wrapped native.
//  Networks without a listed RPC use FALLBACK_GWEI; networks without a native price give null (shown as "No data", never a made-up number).
const { WRAPPED_NATIVE } = require('./networks');
const { SOL_MINT } = require('./solana');

const SOL_BASE_LAMPORTS = 5000;
const SOL_PRIORITY_LAMPORTS = 20000;
const GAS_SWAP = 180000;
const GAS_APPROVAL = 50000;
const GAS_TRANSFER_ERC20 = 65000;
const GAS_TRANSFER_NATIVE = 21000;
const FALLBACK_GWEI = 5;
const TTL = 60000;
const RPC = { // answered eth_gasPrice on 12 Dec 2026
  eth: 'https://ethereum-rpc.publicnode.com', base: 'https://base-rpc.publicnode.com', arbitrum: 'https://arbitrum-one-rpc.publicnode.com',
  bsc: 'https://bsc-rpc.publicnode.com', polygon_pos: 'https://polygon-bor-rpc.publicnode.com', optimism: 'https://optimism-rpc.publicnode.com',
  avax: 'https://avalanche-c-chain-rpc.publicnode.com',
};

function makeFees({ gt, fetch: doFetch = fetch, now = Date.now, rpcs = RPC } = {}) {
  const mem = new Map();
  const cached = (k, fn) => {
    const h = mem.get(k);
    if (h && now() - h.t < TTL) return h.p;
    const p = fn(); mem.set(k, { t: now(), p }); p.catch(() => mem.delete(k)); return p;
  };
  const nativeUsd = (net) => cached('px:' + net, async () => {
    const addr = net === 'solana' ? SOL_MINT : WRAPPED_NATIVE[net];
    if (!addr) return null;
    const r = await gt.get('/networks/' + net + '/tokens/' + addr);
    const px = r && !r.__notFound && r.data ? +r.data.attributes.price_usd : 0;
    return px > 0 ? px : null;
  });
  const gasGwei = (net) => cached('gas:' + net, async () => {
    const url = rpcs[net];
    if (!url) return { gwei: FALLBACK_GWEI, source: 'fallback' };
    try {
      const res = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_gasPrice', params: [] }), signal: AbortSignal.timeout(8000) });
      const j = await res.json();
      const wei = j && typeof j.result === 'string' && /^0x[0-9a-f]+$/i.test(j.result) ? Number(BigInt(j.result)) : 0;
      if (res.ok && wei > 0) return { gwei: wei / 1e9, source: 'rpc' };
    } catch (e) { /* fall through to the constant */ }
    return { gwei: FALLBACK_GWEI, source: 'fallback' };
  });
  // quote(network, {native}) -> {perTxUsd (one swap), approvalUsd (one-time, 0 for native coins and Solana), transferUsd (move the coin to an exchange),
  //   nativeUsd, gasGwei, source} or null when the native coin has no price.
  async function quote(network, { native = false } = {}) {
    let px;
    try { px = await nativeUsd(network); } catch (e) { return null; }
    if (!(px > 0)) return null;
    if (network === 'solana') {
      const tx = ((SOL_BASE_LAMPORTS + SOL_PRIORITY_LAMPORTS) / 1e9) * px;
      return { perTxUsd: tx, approvalUsd: 0, transferUsd: tx, nativeUsd: px, gasGwei: null, source: 'solana-constant' };
    }
    const g = await gasGwei(network);
    const usd = (gas) => gas * g.gwei * 1e-9 * px;
    return { perTxUsd: usd(GAS_SWAP), approvalUsd: native ? 0 : usd(GAS_APPROVAL), transferUsd: usd(native ? GAS_TRANSFER_NATIVE : GAS_TRANSFER_ERC20), nativeUsd: px, gasGwei: g.gwei, source: g.source };
  }
  return { quote };
}

module.exports = { makeFees, RPC, SOL_BASE_LAMPORTS, SOL_PRIORITY_LAMPORTS, GAS_SWAP, GAS_APPROVAL, GAS_TRANSFER_ERC20, GAS_TRANSFER_NATIVE, FALLBACK_GWEI };
