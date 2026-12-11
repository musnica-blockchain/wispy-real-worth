'use strict';
// Glue between Node/Vercel (req, res) and the handler functions.
function send(res, out) {
  res.statusCode = out.status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', out.status === 200 ? 'public, s-maxage=60, stale-while-revalidate=120' : 'no-store');
  res.end(JSON.stringify(out.body));
}
const ipOf = (req) => String((req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || 'x')).split(',')[0].trim();
module.exports = { send, ipOf };
