'use strict';
const handlers = require('../lib/singleton');
const { send, ipOf } = require('../lib/http');
const h = handlers();

module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const get = (k) => String((req.query && req.query[k]) || q.get(k) || '').trim();
  send(res, await h.token(get('mint'), get('raw'), get('decimals'), ipOf(req), get('network') || 'solana', { amount: get('amount'), vbytes: get('vbytes') }));
};
