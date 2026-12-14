'use strict';
// Price history for the chart: CoinGecko market_chart for coin ids, onchain OHLCV of the deepest pool for tokens.
// -> { points: [{t (unix s), c (close USD), v (volume USD)}], source, ok }
const TFS = {
  '1d': { days: 1 },     // last day
  '1w': { days: 7 },     // last week
  '1m': { days: 30 },    // last month
  '1y': { days: 365 },   // last year
  'max': { days: 'max' }, // longest range CoinGecko has
};
const TTL = 300000;
const ID_OK = /^[a-z0-9._-]{1,100}$/i;

function thin(points, max) {
  if (points.length <= max) return points;
  const out = []; const step = (points.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}

function makeHistory({ gt, v3, now = Date.now }) {
  const mem = new Map();
  const cleanPts = (a) => a.filter((p) => p && p.t > 0 && p.c > 0 && Number.isFinite(p.c)).sort((x, y) => x.t - y.t);

  async function coinHistory(id, tf) {
    const cfg = TFS[tf];
    if (!v3 || !v3.enabled) return null;
    let j;
    if (cfg.days === 'max') j = await v3.get('/coins/' + encodeURIComponent(id) + '/market_chart?vs_currency=usd&days=max&interval=daily');
    else j = await v3.get('/coins/' + encodeURIComponent(id) + '/market_chart?vs_currency=usd&days=' + cfg.days + (cfg.days > 90 ? '&interval=daily' : ''));
    if (!j || !Array.isArray(j.prices)) return null;
    const vol = new Map((j.total_volumes || []).map((x) => [x[0], x[1]]));
    let pts = cleanPts(j.prices.map((x) => ({ t: Math.floor(x[0] / 1000), c: +x[1], v: +(vol.get(x[0]) || 0) })));
    // one point per hour for a month, per day for a year or more (the API returns 5-minute / hourly / daily data by range)
    const bucket = tf === '1m' ? 3600 : tf === '1y' || tf === 'max' ? 86400 : 0;
    if (bucket) { const m = new Map(); for (const p of pts) m.set(Math.floor(p.t / bucket), p); pts = [...m.values()]; }
    return { points: pts, source: 'coingecko' };
  }

  async function poolHistory(network, mint, tf, limit) {
    const tk = await gt.get('/networks/' + network + '/tokens/' + mint + '/pools?page=1');
    const pool = ((tk && tk.data) || [])[0];
    if (!pool) return null;
    const addr = pool.attributes && pool.attributes.address;
    if (!addr) return null;
    // The OHLCV price is the price of the pool's BASE token unless told otherwise: ask for the side our token is on.
    const rel = pool.relationships || {};
    const baseId = rel.base_token && rel.base_token.data && rel.base_token.data.id;
    const quoteId = rel.quote_token && rel.quote_token.data && rel.quote_token.data.id;
    const mine = network + '_' + mint;
    const side = quoteId && String(quoteId).toLowerCase() === mine.toLowerCase() && !(baseId && String(baseId).toLowerCase() === mine.toLowerCase()) ? 'quote' : 'base';
    const spec = { '1d': ['minute', 5, 288], '1w': ['hour', 1, 168], '1m': ['hour', 4, 180], '1y': ['day', 1, 365], max: ['day', 1, 1000] }[tf];
    const j = await gt.get('/networks/' + network + '/pools/' + addr + '/ohlcv/' + spec[0] + '?aggregate=' + spec[1] + '&limit=' + spec[2] + '&currency=usd&token=' + side);
    const list = j && j.data && j.data.attributes && j.data.attributes.ohlcv_list;
    if (!Array.isArray(list)) return null;
    return { points: cleanPts(list.map((r) => ({ t: +r[0], c: +r[4], v: +r[5] || 0 }))), source: 'geckoterminal' };
  }

  // network: 'manual' | 'bitcoin' | 'tron' | ... (mint = CoinGecko coin id) or an on-chain network (mint = token address)
  async function history(network, mint, tf = '1w', points = 60) {
    if (!TFS[tf]) return { ok: false, points: [], source: null, error: 'Bad timeframe.' };
    const n = Math.max(2, Math.min(500, Math.floor(+points) || 60));
    const coinNet = ['manual', 'bitcoin', 'tron', 'ton', 'sui', 'hyperliquid'].includes(network);
    if (coinNet && !ID_OK.test(mint)) return { ok: false, points: [], source: null, error: 'Bad coin.' };
    if (!coinNet && !/^[A-Za-z0-9_-]{1,64}$/.test(mint)) return { ok: false, points: [], source: null, error: 'Bad token.' };
    const key = [network, mint, tf, n].join(':');
    const hit = mem.get(key);
    if (hit && now() - hit.t < TTL) return hit.v;
    let v;
    try {
      const r = coinNet ? await coinHistory(mint, tf) : await poolHistory(network, mint, tf, n);
      v = r && r.points.length ? { ok: true, points: thin(r.points, n), source: r.source } : { ok: false, points: [], source: r ? r.source : null };
    } catch (e) { return { ok: false, points: [], source: null }; }
    mem.set(key, { t: now(), v });
    if (mem.size > 300) mem.delete(mem.keys().next().value);
    return v;
  }
  return { history };
}
module.exports = { makeHistory, thin, TFS };
