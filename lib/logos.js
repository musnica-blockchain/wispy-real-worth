'use strict';
// Coin logos and the small CoinGecko v3 (pro host) helper shared with history.js.
// One batched /coins/markets call per wallet fills holding.image; failure never breaks the answer.
const PRO_V3 = 'https://pro-api.coingecko.com/api/v3';
const TTL = 300000;

function makeV3(opts = {}) {
  const env = opts.env || process.env;
  const key = env.COINGECKO_API_KEY || '';
  const gtBase = opts.gt && opts.gt.base ? opts.gt.base : '';
  const base = (env.COINGECKO_V3_BASE || (gtBase ? gtBase.replace(/\/onchain$/, '') : PRO_V3)).replace(/\/$/, '');
  const enabled = !!key && base.includes('pro-api.') && !(opts.gt && (opts.gt.isPublic || opts.gt.isDemo));
  const doFetch = opts.fetch || fetch;
  const now = opts.now || Date.now;
  const mem = new Map();
  function get(p) {
    if (!enabled) return Promise.resolve(null);
    const hit = mem.get(p);
    if (hit && now() - hit.t < TTL) return hit.p;
    const pr = (async () => {
      const res = await doFetch(base + p, { headers: { accept: 'application/json', 'x-cg-pro-api-key': key }, signal: AbortSignal.timeout(15000) });
      if (res.status === 404) return null;
      if (!res.ok) { const e = new Error('CoinGecko answered ' + res.status); e.status = res.status; throw e; }
      return res.json();
    })();
    mem.set(p, { t: now(), p: pr });
    if (mem.size > 300) mem.delete(mem.keys().next().value);
    pr.catch(() => mem.delete(p));
    return pr;
  }
  return { enabled, get };
}

const ID_OK = /^[a-z0-9._-]{1,100}$/i;
// rows: wallet holdings (row.image may be set from GeckoTerminal). idOf(row) -> CoinGecko coin id or null.
// Order: CoinGecko coin image (one batch), else the image the row already has, else null.
async function fillImages(v3, rows, idOf, infoImage) {
  for (const r of rows) if (r.image === undefined) r.image = null;
  try {
    const ids = [...new Set(rows.map((r) => idOf(r)).filter((i) => typeof i === 'string' && ID_OK.test(i)))].slice(0, 250);
    if (!ids.length || !v3 || !v3.enabled) return rows;
    const j = await v3.get('/coins/markets?vs_currency=usd&per_page=250&ids=' + ids.map(encodeURIComponent).join(','));
    const img = new Map((Array.isArray(j) ? j : []).filter((c) => c && c.image).map((c) => [c.id, c.image]));
    for (const r of rows) { const u = img.get(idOf(r)); if (u) r.image = u; }
  } catch (e) { /* logos are optional */ }
  // Last chance: the on-chain token info often has a logo the balances call did not (limited to 12 rows, 4 at a time).
  if (typeof infoImage === 'function') {
    const todo = rows.filter((r) => !r.image && r.network && r.network !== 'manual').slice(0, 12);
    for (let i = 0; i < todo.length; i += 4) {
      await Promise.all(todo.slice(i, i + 4).map(async (r) => {
        try { const u = await Promise.race([infoImage(r), new Promise((res) => setTimeout(() => res(null), 5000))]); if (typeof u === 'string' && /^https:\/\//.test(u) && !/missing/.test(u)) r.image = u; } catch (e) { /* ignore */ }
      }));
    }
  }
  return rows;
}

module.exports = { makeV3, fillImages };
