'use strict';
// Public sample wallets shown as buttons. Only addresses that an organisation itself publishes (its own docs or help pages),
// or program-owned vaults. Never a private person's wallet.
const SAMPLES = [
  { id: 'raydium', label: 'Raydium fee wallet', note: 'protocol fee wallet that buys RAY, address published in the Raydium docs', address: 'projjosVCPQH49d5em7VYS7fJZzaqKixqKtus7yk416', source: 'https://docs.raydium.io/raydium/protocol/developers/addresses' },
  { id: 'orca', label: 'Orca Climate Fund', note: 'a DAO fund, address published in the Orca docs', address: 'DrhE25wu3PRGtBCtzsry6ToiGjhwBzCnYGpvv53qxh9X', source: 'https://docs.orca.so/governance/treasury' },
  { id: 'marinade', label: 'Marinade DAO treasury', note: 'address published in the Marinade help centre', address: 'B56RWQGf9RFw7t8gxPzrRvk5VRmB5DoF94aLoJ25YtvG', source: 'https://help.marinade.finance/en/articles/12046462-the-mnde-token' },
  { id: 'vault', label: 'A big public vault', note: 'program-owned address, $29M, junk coins: a stress test', address: 'GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ', source: '' },
  { id: 'ens', label: 'ENS DAO treasury', note: 'the ENS DAO treasury, wallet.ensdao.eth', address: '0xFe89cc7aBB2C4183683ab71653C4cdc9B02D44b7', source: 'https://app.ens.domains/wallet.ensdao.eth' },
  { id: 'btc-genesis', label: "Bitcoin's first address", note: 'the first Bitcoin address, from the genesis block', address: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', source: 'https://en.bitcoin.it/wiki/Genesis_block' },
];
const isSample = (a) => typeof a === 'string' && SAMPLES.some((s) => s.address === a || (a.startsWith('0x') && s.address.toLowerCase() === a.toLowerCase()));
module.exports = { SAMPLES, isSample };
