'use strict';
const handlers = require('../lib/singleton');
const { send, ipOf } = require('../lib/http');
const h = handlers();

module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const address = (req.query && req.query.address) || url.searchParams.get('address') || '';
  send(res, await h.wallet(String(address).trim(), ipOf(req)));
};
