'use strict';
// Supported networks (Solana first), address detection, wrapped native tokens and EVM stablecoin rules.
const { ADDRESS: SOLANA_ADDRESS, SOL_MINT } = require('./solana');

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
// Every EVM network CoinGecko's wallet balances endpoint supports (one request, verified 12 Dec 2026).
const EVM_NETWORKS = ['eth', 'base', 'arbitrum', 'bsc', 'polygon_pos', 'optimism', 'avax', 'linea', 'zksync', 'unichain', 'world-chain', 'hyperevm', 'monad', 'stable', 'robinhood', 'arc'];
const EVM_NETWORKS_QUERY = EVM_NETWORKS.join(',');
const NETWORKS = ['solana', ...EVM_NETWORKS];
const NETWORK_SET = new Set(NETWORKS);
const EVM_NETWORK_SET = new Set(EVM_NETWORKS);

const NATIVE_SENTINEL = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// Wrapped native token addresses for EVM pool lookups (stored lowercase; CoinGecko returns lowercase EVM addresses).
const WRAPPED_NATIVE = {
  eth: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',         // WETH
  base: '0x4200000000000000000000000000000000000006',        // WETH
  optimism: '0x4200000000000000000000000000000000000006',    // WETH
  arbitrum: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1',    // WETH
  bsc: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',         // WBNB
  polygon_pos: '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270', // WPOL / WMATIC
  avax: '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7',        // WAVAX
  linea: '0xe5d7c2a44ffddf6b295a15c148167daaaf5cf34f',       // WETH
  zksync: '0x5aea5775959fbc2557cc8789bc1bf90a239d9a91',      // WETH
  unichain: '0x4200000000000000000000000000000000000006',    // WETH
  'world-chain': '0x4200000000000000000000000000000000000006', // WETH
  hyperevm: '0x5555555555555555555555555555555555555555',    // WHYPE
};

const EVM_STABLE_SYMBOLS = new Set(['USDC', 'USDT', 'DAI', 'USDC.e', 'USDbC', 'FDUSD', 'USDe', 'PYUSD']);
const EVM_STABLE_UPPER = new Set([...EVM_STABLE_SYMBOLS].map((s) => s.toUpperCase()));

const isSolanaAddress = (a) => typeof a === 'string' && SOLANA_ADDRESS.test(a);
const isEvmAddress = (a) => typeof a === 'string' && EVM_ADDRESS.test(a);

// ---- Bitcoin, Tron, TON, Sui: real checksum validation (no loose regex alone) ----
const crypto = require('crypto');
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n;
  for (const ch of s) { const i = B58.indexOf(ch); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let hex = n === 0n ? '' : n.toString(16); if (hex.length % 2) hex = '0' + hex;
  let lead = 0; while (lead < s.length && s[lead] === '1') lead++;
  return Buffer.concat([Buffer.alloc(lead), Buffer.from(hex, 'hex')]);
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
// base58check: returns the payload after the version byte when the 4-byte double-SHA256 checksum matches, else null
function b58check(s) {
  if (typeof s !== 'string' || s.length < 26 || s.length > 36) return null;
  const b = b58decode(s);
  if (!b || b.length !== 25) return null;
  const sum = sha256(sha256(b.subarray(0, 21))).subarray(0, 4);
  return sum.equals(b.subarray(21)) ? { version: b[0], payload: b.subarray(1, 21) } : null;
}
const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Poly(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]; }
  return chk >>> 0;
}
function convert5to8(data) {
  let acc = 0; let bits = 0; const out = [];
  for (const v of data) { acc = (acc << 5) | v; bits += 5; while (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); } acc &= (1 << bits) - 1; }
  return bits >= 5 || acc !== 0 ? null : out; // leftover bits must be zero padding of < 5 bits
}
// SegWit address (BIP-173 bech32 for witness v0, BIP-350 bech32m for v1+). Mainnet only (hrp "bc").
function isBitcoinSegwit(a) {
  if (typeof a !== 'string' || a.length < 14 || a.length > 74) return false;
  if (a !== a.toLowerCase() && a !== a.toUpperCase()) return false;
  const s = a.toLowerCase();
  const pos = s.lastIndexOf('1');
  if (pos < 1 || s.slice(0, pos) !== 'bc' || pos + 7 > s.length) return false;
  const data = [];
  for (const ch of s.slice(pos + 1)) { const i = BECH.indexOf(ch); if (i < 0) return false; data.push(i); }
  const hrpExp = [3, 3, 0, 2, 3];
  const chk = bech32Poly([...hrpExp, ...data]);
  const ver = data[0];
  if (ver > 16) return false;
  if (chk !== (ver === 0 ? 1 : 0x2bc830a3)) return false;
  const prog = convert5to8(data.slice(1, -6));
  if (!prog || prog.length < 2 || prog.length > 40) return false;
  if (ver === 0 && prog.length !== 20 && prog.length !== 32) return false;
  if (ver === 1 && prog.length !== 32) return false;
  return true;
}
function isBitcoinAddress(a) {
  if (isBitcoinSegwit(a)) return true;
  const r = typeof a === 'string' && /^[13]/.test(a) ? b58check(a) : null;
  return !!r && (r.version === 0 || r.version === 5);
}
const isTronAddress = (a) => typeof a === 'string' && a[0] === 'T' && a.length === 34 && !!(b58check(a) && b58check(a).version === 0x41);
const isSuiAddress = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{64}$/.test(a);
function crc16(buf) { let crc = 0; for (const b of buf) { crc ^= b << 8; for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; } return crc; }
// TON: raw "0:<64 hex>" or friendly (48 chars, base64 / base64url, CRC16 checked, mainnet tags only)
function isTonAddress(a) {
  if (typeof a !== 'string') return false;
  if (/^-?[01]:[0-9a-fA-F]{64}$/.test(a)) return true;
  if (!/^[A-Za-z0-9_-]{48}$/.test(a)) return false;
  const b = Buffer.from(a.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (b.length !== 36) return false;
  if (b[0] !== 0x11 && b[0] !== 0x51) return false; // bounceable / non-bounceable, not the test network
  if (b[1] !== 0 && b[1] !== 0xff) return false;
  return crc16(b.subarray(0, 34)) === ((b[34] << 8) | b[35]);
}
const chainOf = (a) => (isEvmAddress(a) ? 'evm' : isSuiAddress(a) ? 'sui' : isBitcoinAddress(a) ? 'bitcoin' : isTronAddress(a) ? 'tron' : isTonAddress(a) ? 'ton' : isSolanaAddress(a) ? 'solana' : null);
// Networks served from exchange order books (CoinGecko coin ids), not from on-chain pools.
const NATIVE_NETWORKS = ['bitcoin', 'tron', 'ton', 'sui', 'hyperliquid', 'manual'];
const NATIVE_NETWORK_SET = new Set(NATIVE_NETWORKS);
const isNativeNetwork = (n) => typeof n === 'string' && NATIVE_NETWORK_SET.has(n);
const isValidNetwork = (n) => typeof n === 'string' && NETWORK_SET.has(n);
const isEvmNetwork = (n) => typeof n === 'string' && EVM_NETWORK_SET.has(n);

function normAddr(a, network = 'solana') {
  if (typeof a !== 'string') return '';
  return network === 'solana' ? a : a.toLowerCase();
}

function isNativeAddress(a) {
  if (typeof a !== 'string') return false;
  const lo = a.toLowerCase();
  return lo === NATIVE_SENTINEL || lo === ZERO_ADDRESS;
}

function wrappedAddress(addr, network = 'solana') {
  if (network === 'solana') return addr;
  const lo = normAddr(addr, network);
  return isNativeAddress(lo) && WRAPPED_NATIVE[network] ? WRAPPED_NATIVE[network] : lo;
}

function isNativeToken(addr, network = 'solana') {
  if (network === 'solana') return addr === SOL_MINT;
  const lo = normAddr(addr, network);
  return (!!WRAPPED_NATIVE[network] && lo === WRAPPED_NATIVE[network]) || isNativeAddress(lo);
}

function isEvmStable(symbol, price) {
  if (typeof symbol !== 'string') return false;
  const px = +price;
  return EVM_STABLE_UPPER.has(symbol.trim().toUpperCase()) && px > 0 && Math.abs(px - 1) <= 0.02;
}

module.exports = {
  isBitcoinAddress, isTronAddress, isTonAddress, isSuiAddress, NATIVE_NETWORKS, isNativeNetwork,
  SOLANA_ADDRESS,
  EVM_ADDRESS,
  EVM_NETWORKS,
  EVM_NETWORKS_QUERY,
  NETWORKS,
  NETWORK_SET,
  EVM_NETWORK_SET,
  NATIVE_SENTINEL,
  ZERO_ADDRESS,
  WRAPPED_NATIVE,
  EVM_STABLE_SYMBOLS,
  isSolanaAddress,
  isEvmAddress,
  chainOf,
  isValidNetwork,
  isEvmNetwork,
  normAddr,
  isNativeAddress,
  wrappedAddress,
  isNativeToken,
  isEvmStable,
};
