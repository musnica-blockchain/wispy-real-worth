'use strict';
// Price history for the chart: CoinGecko market_chart for coin ids, onchain OHLCV of the deepest pool for tokens.
// -> { points: [{t (unix s), c (close USD), v (volume USD)}], source, ok }
const TFS = {
  '1h': { days: 1, agg: 'hour', n: 1 },   // last day
  '4h': { days: 7, agg: 'hour', n: 4 },    // last week
  '1d': { days: 90, agg: 'day', n: 1 },    // last 3 months
  '1w': { days: 'max', agg: 'day', n: 7 }, // longest range CoinGecko has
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
    let pts = j.prices.map((x) => ({ t: Math.floor(x[0] / 1000), c: +x[1], v: +(vol.get(x[0]) || 0) }));
    pts = cleanPts(pts);
    // keep one point per 4 h for 4h (1h data is hourly for <=90 days; 1d range is hourly-ish too, so bucket to a day)
    const bucket = tf === '4h' ? 14400 : tf === '1d' ? 86400 : tf === '1w' ? 604800 : 0;
    if (bucket) { const m = new Map(); for (const p of pts) m.set(Math.floor(p.t / bucket), p); pts = [...m.values()]; }
    return { points: pts, source: 'coingecko' };
  }

  async function poolHistory(network, poolMint, tf, limit) {
    const cfg = TFS[tf];
    const tk = await gt.get('/networks/' + network + '/tokens/' + poolMint + '/pools?page=1');
    const pool = ((tk && tk.data) || [])[0];
    if (!pool) return null;
    const addr = pool.attributes && pool.attributes.address;
    if (!addr) return null;
    const unit = tf === '1h' ? 'minute' : tf === '4h' ? 'hour' : 'day';
    const agg = tf === '1h' ? 15 : tf === '4h' ? 4 : tf === '1w' ? 1 : 1;
    const want = tf === '1w' ? Math.min(500, limit * 7) : limit;
    const j = await gt.get('/networks/' + network + '/pools/' + addr + '/ohlcv/' + unit + '?aggregate=' + agg + '&limit=' + Math.min(1000, want) + '&currency=usd');
    const list = j && j.data && j.data.attributes && j.data.attributes.ohlcv_list;
    if (!Array.isArray(list)) return null;
    let pts = cleanPts(list.map((r) => ({ t: +r[0], c: +r[4], v: +r[5] || 0 })));
    if (tf === '1w') { const m = new Map(); for (const p of pts) m.set(Math.floor(p.t / 604800), p); pts = [...m.values()]; }
    return { points: pts, source: 'geckoterminal' };
  }

  // network: 'manual' | 'bitcoin' | 'tron' | ... (mint = CoinGecko coin id) or an on-chain network (mint = token address)
  async function history(network, mint, tf = '1d', points = 60) {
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
