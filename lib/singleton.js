'use strict';
// One shared set of handlers per process (shared cache, shared CoinGecko pacing). Created on first use.
const { makeHandlers } = require('./handlers');
let h = null;
module.exports = () => (h || (h = makeHandlers()));
