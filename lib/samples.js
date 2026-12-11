'use strict';
// Public sample wallets shown as buttons. Only addresses that an organisation itself publishes (its own docs or help pages),
// or program-owned vaults. Never a private person's wallet.
const SAMPLES = [
  { id: 'orca', label: 'Orca Climate Fund', note: 'a DAO fund, address published in the Orca docs', address: 'DrhE25wu3PRGtBCtzsry6ToiGjhwBzCnYGpvv53qxh9X', source: 'https://docs.orca.so/governance/treasury' },
  { id: 'marinade', label: 'Marinade DAO treasury', note: 'address published in the Marinade help centre', address: 'B56RWQGf9RFw7t8gxPzrRvk5VRmB5DoF94aLoJ25YtvG', source: 'https://help.marinade.finance/en/articles/12046462-the-mnde-token' },
  { id: 'vault', label: 'A big public vault', note: 'program-owned address, $29M, junk coins: a stress test', address: 'GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ', source: '' },
];
module.exports = { SAMPLES, isSample: (a) => SAMPLES.some((s) => s.address === a) };
