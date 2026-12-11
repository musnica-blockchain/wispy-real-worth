'use strict';
// Minimal Solana JSON-RPC reads (no SDK): SOL balance and every SPL / Token-2022 token account of a wallet.
const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com';
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const SOL_MINT = 'So11111111111111111111111111111111111111112';
// Native SOL kept back from the sale: network fees, the USDC token account and the rent a wallet must keep. Not counted as sold.
const RESERVE_LAMPORTS = 10000000n; // 0.01 SOL
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function makeRpc(opts = {}) {
  const env = opts.env || process.env;
  const url = env.SOLANA_RPC_URL || DEFAULT_RPC;
  const doFetch = opts.fetch || fetch;
  const wait = opts.retryMs != null ? opts.retryMs : 1200;
  let id = 0;
  async function call(method, params, tries = 3) {
    for (let attempt = 0; attempt < tries; attempt++) {
      const res = await doFetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 429) { await new Promise((r) => setTimeout(r, wait * (attempt + 1))); continue; }
      if (!res.ok) throw new Error('Solana RPC answered ' + res.status);
      const j = await res.json();
      if (j.error) {
        if (j.error.code === 429) { await new Promise((r) => setTimeout(r, wait * (attempt + 1))); continue; }
        const e = new Error('Solana RPC: ' + (j.error.message || 'error'));
        e.code = j.error.code;
        throw e;
      }
      return j.result;
    }
    throw new Error('Solana RPC rate limit');
  }
  return {
    url,
    // Everything a wallet holds: lamports plus token balances merged per mint (a wallet can hold several accounts of one mint).
    async balances(owner) {
      const [sol, ...lists] = await Promise.all([
        call('getBalance', [owner]),
        ...TOKEN_PROGRAMS.map((p) => call('getTokenAccountsByOwner', [owner, { programId: p }, { encoding: 'jsonParsed' }])),
      ]);
      const byMint = new Map();
      let accounts = 0;
      for (const l of lists) {
        for (const a of (l && l.value) || []) {
          accounts++;
          const info = a.account && a.account.data && a.account.data.parsed && a.account.data.parsed.info;
          if (!info || !info.tokenAmount) continue;
          if (info.state === 'frozen') continue; // frozen token accounts cannot be sold
          if (Array.isArray(info.extensions) && info.extensions.some((x) => x && x.extension === 'nonTransferableAccount')) continue;
          const raw = BigInt(info.tokenAmount.amount || '0');
          if (raw <= 0n) continue;
          const dec = info.tokenAmount.decimals;
          if (dec === 0 && raw === 1n) continue; // an NFT, not a fungible coin
          const cur = byMint.get(info.mint);
          if (cur) cur.raw += raw; else byMint.set(info.mint, { mint: info.mint, raw, decimals: dec });
        }
      }
      const lamports = BigInt((sol && sol.value) || 0);
      const wsol = byMint.get(SOL_MINT);
      byMint.delete(SOL_MINT);
      // native SOL and wrapped SOL are the same thing for a sale: add them together (minus the 0.01 SOL kept back)
      const reserved = lamports > RESERVE_LAMPORTS ? RESERVE_LAMPORTS : lamports;
      const solRaw = lamports - reserved + (wsol ? wsol.raw : 0n);
      const tokens = [...byMint.values()].map((t) => ({ mint: t.mint, raw: t.raw.toString(), decimals: t.decimals }));
      if (solRaw > 0n) tokens.push({ mint: SOL_MINT, raw: solRaw.toString(), decimals: 9 });
      return { accounts, tokens, reservedLamports: reserved.toString() };
    },
  };
}
module.exports = { RESERVE_LAMPORTS, makeRpc, DEFAULT_RPC, SOL_MINT, ADDRESS, TOKEN_PROGRAMS };
