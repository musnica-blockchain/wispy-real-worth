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
const chainOf = (a) => (isSolanaAddress(a) ? 'solana' : isEvmAddress(a) ? 'evm' : null);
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
