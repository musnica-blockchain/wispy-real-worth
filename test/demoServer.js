'use strict';
// Serves public/ plus /api/wallet and /api/token from REAL recorded answers (public/samples, made by scripts/record.js).
// Used for the screenshots and the browser layout test, so neither needs API quota.
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', 'public');
const dir = path.join(root, 'samples');
// the first recorded sample (public/samples/<address>.json, made by scripts/record.js) stands in for the live api
const { SAMPLES } = require('../lib/samples');
const file = () => { const s = SAMPLES.find((x) => fs.existsSync(path.join(dir, x.address + '.json'))); return s ? s.address + '.json' : null; };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const has = () => !!file();

async function start() {
  const rec = JSON.parse(fs.readFileSync(path.join(dir, file()), 'utf8'));
  const wallet = rec.wallet; const tokens = rec.tokens;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    if (u.pathname === '/api/wallet') return u.searchParams.get('address') === wallet.address ? json(200, wallet) : json(400, { error: 'Paste a Solana wallet address (32 to 44 letters and numbers).' });
    if (u.pathname === '/api/token') { const t = tokens[u.searchParams.get('mint')]; return t && !t.error ? json(200, t) : json(502, { error: 'Could not reach the data source. Try again in a minute.' }); }
    const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream'); fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, r));
  return { server, url: 'http://localhost:' + server.address().port, address: wallet.address, wallet, tokens };
}
const chromeExe = () => {
  const cands = [process.env.CHROME_PATH, path.join(process.env.HOME || '', '.cache/ms-playwright/chromium_headless_shell-1217/chrome-headless-shell-linux64/chrome-headless-shell')];
  return cands.find((c) => c && fs.existsSync(c));
};
module.exports = { start, has, chromeExe };
