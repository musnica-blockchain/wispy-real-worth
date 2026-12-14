'use strict';
const handlers = require('../lib/singleton');
const { send, ipOf } = require('../lib/http');
const h = handlers();

module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const items = (req.query && req.query.items) || url.searchParams.get('items') || '';
  send(res, await h.manual(String(items).trim(), ipOf(req)));
};
