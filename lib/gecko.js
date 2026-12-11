'use strict';
// Tiny CoinGecko on-chain (GeckoTerminal) client: key header, spacing for the free tier, 429 backoff,
// 60 s memory cache, optional on-disk cache for development (GT_CACHE_DIR).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PRO = 'https://pro-api.coingecko.com/api/v3/onchain';
const PUBLIC = 'https://api.geckoterminal.com/api/v2';

function makeClient(opts = {}) {
  const env = opts.env || process.env;
  const key = env.COINGECKO_API_KEY || '';
  const base = (env.COINGECKO_BASE || (key ? PRO : PUBLIC)).replace(/\/$/, '');
  const isPublic = base.includes('geckoterminal.com');
  const isDemo = !isPublic && !base.includes('pro-api.');
  let gap = opts.minGapMs != null ? opts.minGapMs : (isPublic ? 2300 : isDemo ? 2100 : 0);
  const slowGap = opts.slowGapMs != null ? opts.slowGapMs : 6500;
  const backoff = opts.backoffMs != null ? opts.backoffMs : 5000;
  const ttl = opts.ttlMs != null ? opts.ttlMs : 60000;
  const diskDir = opts.diskDir !== undefined ? opts.diskDir : env.GT_CACHE_DIR || '';
  const doFetch = opts.fetch || fetch;
  const mem = new Map();
  let chain = Promise.resolve();
  let last = 0;
  const stats = { requests: 0, cached: 0, rateLimited: 0 };

  function headers() {
    const h = { accept: 'application/json;version=20230302' };
    // A free CoinGecko Demo key works on api.coingecko.com with its own header; paid keys use the pro host.
    if (key && !isPublic) h[base.includes('pro-api.') ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = key;
    return h;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function rawGet(p) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = last + gap - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      stats.requests++;
      const res = await doFetch(base + p, { headers: headers(), signal: AbortSignal.timeout(15000) });
      if (res.status === 429) {
        stats.rateLimited++;
        // The free tier allows fewer calls than its 30/min headline in practice: slow down for the rest of the run.
        if ((isPublic || isDemo) && gap) gap = Math.max(gap, slowGap);
        await sleep(backoff * (attempt + 1)); continue;
      }
      if (res.status === 404) return { __notFound: true };
      if (!res.ok) { const e = new Error('CoinGecko answered ' + res.status); e.status = res.status; throw e; }
      return res.json();
    }
    const e = new Error('CoinGecko rate limit, try again in a minute'); e.status = 429; throw e;
  }

  // Calls are queued one after another when a gap is needed (free tier), parallel otherwise.
  function get(p) {
    const hit = mem.get(p);
    if (hit && Date.now() - hit.t < ttl) { stats.cached++; return Promise.resolve(hit.v); }
    let file = '';
    if (diskDir) {
      file = path.join(diskDir, crypto.createHash('sha1').update(p).digest('hex').slice(0, 16) + '.json');
      if (fs.existsSync(file)) { stats.cached++; const v = JSON.parse(fs.readFileSync(file, 'utf8')); mem.set(p, { t: Date.now(), v }); return Promise.resolve(v); }
    }
    const run = async () => {
      const v = await rawGet(p);
      if (!v.__notFound) {
        mem.set(p, { t: Date.now(), v });
        if (file) { fs.mkdirSync(diskDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); }
      }
      return v;
    };
    if (!gap) return run();
    const next = chain.then(run, run);
    chain = next.catch(() => {});
    return next;
  }

  return { get, stats, base, isPublic, isDemo, hasKey: !!key };
}

module.exports = { makeClient, PRO, PUBLIC };
