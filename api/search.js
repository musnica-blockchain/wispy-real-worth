'use strict';
const handlers = require('../lib/singleton');
const { send, ipOf } = require('../lib/http');
const h = handlers();

module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const q = (req.query && req.query.q) || url.searchParams.get('q') || '';
  send(res, await h.search(String(q).trim(), ipOf(req)));
};
