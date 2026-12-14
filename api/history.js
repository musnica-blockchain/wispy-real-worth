'use strict';
const handlers = require('../lib/singleton');
const { send } = require('../lib/http');
const h = handlers();

module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const get = (k) => String((req.query && req.query[k]) || q.get(k) || '').trim();
  send(res, await h.history(get('network') || 'solana', get('mint'), get('tf') || '1d', get('points') || 60));
};
