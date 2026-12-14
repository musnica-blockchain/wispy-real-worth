'use strict';
// Local dev server: static files from /public plus the two api functions. `npm run dev`
const http = require('http');
const fs = require('fs');
const path = require('path');
try { for (const l of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && m[2] && !(m[1] in process.env)) process.env[m[1]] = m[2]; } } catch (e) { /* no .env is fine */ }
const wallet = require('./api/wallet');
const token = require('./api/token');
const search = require('./api/search');
const manual = require('./api/manual');
const history = require('./api/history');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon' };
const root = path.join(__dirname, 'public');

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/wallet') return wallet(req, res);
  if (u.pathname === '/api/token') return token(req, res);
  if (u.pathname === '/api/search') return search(req, res);
  if (u.pathname === '/api/manual') return manual(req, res);
  if (u.pathname === '/api/history') return history(req, res);
  const f = path.normalize(path.join(root, u.pathname === '/' ? 'index.html' : u.pathname));
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end('Not found'); }
  res.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
});
if (require.main === module) server.listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));
module.exports = server;
