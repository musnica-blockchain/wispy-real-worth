'use strict';
const { makeHandlers } = require('./handlers');
let h = null;
module.exports = () => (h || (h = makeHandlers()));
