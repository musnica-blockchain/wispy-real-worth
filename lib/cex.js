'use strict';
// Exchange order books from CoinGecko (GET /coins/{id}/tickers?depth=true&order=volume_desc on the pro host) and the sell-side maths on them.
//
// MODEL (written in .work/wf-dec12/A/NOTES.md too):
//  * A venue is one exchange pair that CoinGecko reports as live: not stale, not anomalous, trust_score green (CoinGecko returns null for
//    every pair today, so null is accepted and yellow/red are refused), quoted in USD / USDT / USDC / FDUSD, with a spread, a 2% sell depth
//    (cost_to_move_down_usd = USD of sell orders that push the price down 2%) and a 24 h volume. Its price must be within 2% of the median
//    venue price and within 10% of the on-chain price (a venue that quotes another price is a bad feed, not a bargain).
//  * Sold amount u (USD at the on-chain price) on a venue with 2% depth D costs: half the spread + the taker fee (TAKER_FEE, 0.10% = the
//    standard fee of the big spot exchanges at the lowest tier) + an impact that grows linearly from 0 to MAX_IMPACT (2%) as u goes from 0 to D.
//    Received = u*(1 - spread/2 - fee) - (MAX_IMPACT/2) * u^2 / D.
//  * Nothing is extrapolated past a venue's 2% depth: a venue takes at most D. Whatever no venue can take goes to the next venue, then to the
//    on-chain pools (exit.js); what nobody can take is counted as $0 and flagged.
//  * Two guards against padded books (CoinGecko cannot tell us which exchanges to trust any more): a venue's depth never counts for more than its own
//    24 h volume (DEPTH_VOL_CAP), and never for more than OUTLIER_DEPTH_X times the median depth of the usable venues.
//  * Only the first page (the 100 busiest pairs) is read; the long tail of small venues is ignored, which can only make the answer more cautious.
const { isNativeToken } = require('./networks');

const TAKER_FEE = 0.001;       // 0.10% per sale
const MAX_IMPACT = 0.02;       // the depth figure is "cost to move the price 2%"
const QUOTES = new Set(['USD', 'USDT', 'USDC', 'FDUSD']);
const DEPTH_VOL_CAP = 1;       // a venue's depth <= its 24 h USD volume
const OUTLIER_DEPTH_X = 3;     // a venue's depth <= 3 x the median depth
const VENUE_PRICE_TOL = 0.02;  // vs the median venue price
const REF_PRICE_TOL = 0.10;    // vs the on-chain price
const MAX_VENUES = 25;         // the deepest 25 pairs are enough and keep the routing fast
const TOP_EXCHANGES = 5;
const TTL = 60000;
const PRO_V3 = 'https://pro-api.coingecko.com/api/v3';

// A wrapped native coin (WETH, WSOL...) trades on exchanges under the native coin's id.
const NATIVE_COIN_ID = {
  solana: 'solana', eth: 'ethereum', base: 'ethereum', optimism: 'ethereum', arbitrum: 'ethereum', linea: 'ethereum', zksync: 'ethereum',
  unichain: 'ethereum', 'world-chain': 'ethereum', bsc: 'binancecoin', polygon_pos: 'polygon-ecosystem-token', avax: 'avalanche-2', hyperevm: 'hyperliquid',
};
function coinIdFor(network, addr, tokenCoinId) {
  if (addr && isNativeToken(addr, network) && NATIVE_COIN_ID[network]) return NATIVE_COIN_ID[network];
  return typeof tokenCoinId === 'string' && tokenCoinId ? tokenCoinId : null;
}

const median = (a) => { const s = a.slice().sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
const num = (x) => { if (x == null || x === '') return NaN; const n = +x; return Number.isFinite(n) ? n : NaN; };

// Raw CoinGecko tickers -> usable venues (sorted by depth, deepest first).
const KNOWN_EXCHANGES = new Set(['binance', 'gdax', 'coinbase-exchange', 'kraken', 'okex', 'okx', 'bybit_spot', 'bitfinex', 'kucoin', 'gate', 'huobi', 'htx', 'crypto_com', 'bitstamp', 'upbit', 'bitget', 'mxc', 'gemini', 'bitvavo', 'bitflyer', 'bithumb', 'binance_us', 'revolut-x', 'whitebit', 'bingx']);

function pickVenues(tickers, { refPrice = 0, coinId = null } = {}) {
  if (!Array.isArray(tickers)) return [];
  let c = [];
  for (const t of tickers) {
    if (!t || !t.market || t.is_stale || t.is_anomaly) continue;
    // CoinGecko gives small or unrated venues a null trust score; those are the ones that fake volume. Only a green score or a well-known exchange counts.
    if (t.trust_score === 'green' ? false : !(t.trust_score == null && KNOWN_EXCHANGES.has(String(t.market.identifier || '').toLowerCase()))) continue;
    if (coinId && t.coin_id && t.coin_id !== coinId) continue;
    if (!QUOTES.has(String(t.target || '').toUpperCase())) continue;
    const price = num(t.converted_last && t.converted_last.usd);
    const spread = num(t.bid_ask_spread_percentage);
    const depth = num(t.cost_to_move_down_usd);
    const vol = num(t.converted_volume && t.converted_volume.usd);
    if (!(price > 0) || !(spread >= 0) || !(depth > 0) || !(vol > 0)) continue;
    c.push({ id: String(t.market.identifier || t.market.name), name: String(t.market.name || t.market.identifier), target: String(t.target).toUpperCase(), price, spreadPct: spread, depthRaw: depth, volumeUsd: vol });
  }
  if (!c.length) return [];
  const mid = median(c.map((v) => v.price));
  c = c.filter((v) => Math.abs(v.price / mid - 1) <= VENUE_PRICE_TOL && !(refPrice > 0 && Math.abs(v.price / refPrice - 1) > REF_PRICE_TOL));
  if (!c.length) return [];
  const capped = c.map((v) => Math.min(v.depthRaw, DEPTH_VOL_CAP * v.volumeUsd));
  const cap = OUTLIER_DEPTH_X * median(capped);
  return c.map((v, i) => ({ ...v, depthUsd: Math.min(capped[i], cap), c0: v.spreadPct / 200 + TAKER_FEE }))
    .filter((v) => v.depthUsd > 0).sort((a, b) => b.depthUsd - a.depthUsd).slice(0, MAX_VENUES);
}

// Sell `usd` (value at the on-chain price) into the venues, always taking the cheapest next slice (marginal cost). Never past a venue's depth.
// Returns { outUsd, soldUsd, unfilledUsd, byVenue: [{id, name, soldUsd}] }.
function cexSell(venues, usd, steps = 100) {
  const res = { outUsd: 0, soldUsd: 0, unfilledUsd: Math.max(0, usd || 0), byVenue: [] };
  if (!venues || !venues.length || !(usd > 0)) return res;
  const cap = venues.reduce((s, v) => s + v.depthUsd, 0);
  const total = Math.min(usd, cap);
  const dc = total / steps;
  const used = venues.map(() => 0);
  const out = (v, u) => u * (1 - v.c0) - (MAX_IMPACT / 2) * (u * u) / v.depthUsd;
  let got = 0;
  for (let s = 0; s < steps; s++) {
    let best = -1; let bestGain = -Infinity;
    for (let i = 0; i < venues.length; i++) {
      const v = venues[i];
      if (used[i] + dc > v.depthUsd * (1 + 1e-9)) continue;
      const g = out(v, used[i] + dc) - out(v, used[i]);
      if (g > bestGain) { bestGain = g; best = i; }
    }
    if (best < 0) break;
    used[best] += dc; got += bestGain;
  }
  const sold = used.reduce((a, b) => a + b, 0);
  res.outUsd = got; res.soldUsd = sold; res.unfilledUsd = Math.max(0, usd - sold);
  res.byVenue = venues.map((v, i) => ({ id: v.id, name: v.name, soldUsd: used[i] })).filter((x) => x.soldUsd > 0);
  return res;
}

// Answer block: top exchanges by depth (pairs of one exchange added up), with what the route sent to each.
function summarise(venues, byVenue) {
  const sold = new Map(byVenue.map((b) => [b.id, 0]));
  for (const b of byVenue) sold.set(b.id, (sold.get(b.id) || 0) + b.soldUsd);
  const ex = new Map();
  for (const v of venues) {
    const e = ex.get(v.id) || { name: v.name, depthUsd: 0, spreadPct: Infinity, soldUsd: 0, seen: false };
    e.depthUsd += v.depthUsd; e.spreadPct = Math.min(e.spreadPct, v.spreadPct);
    if (!e.seen) { e.soldUsd += sold.get(v.id) || 0; e.seen = true; }
    ex.set(v.id, e);
  }
  const list = [...ex.values()].sort((a, b) => b.depthUsd - a.depthUsd).slice(0, TOP_EXCHANGES).map((e) => ({ name: e.name, depthUsd: e.depthUsd, spreadPct: e.spreadPct, soldUsd: e.soldUsd }));
  return { depthUsd: venues.reduce((s, v) => s + v.depthUsd, 0), volume24Usd: venues.reduce((s, v) => s + v.volumeUsd, 0), exchanges: list, venues: venues.length };
}

function makeCex(opts = {}) {
  const env = opts.env || process.env;
  const key = env.COINGECKO_API_KEY || '';
  const gtBase = opts.gt && opts.gt.base ? opts.gt.base : '';
  const base = (env.COINGECKO_V3_BASE || (gtBase ? gtBase.replace(/\/onchain$/, '') : PRO_V3)).replace(/\/$/, '');
  const enabled = !!key && base.includes('pro-api.') && !(opts.gt && (opts.gt.isPublic || opts.gt.isDemo));
  const doFetch = opts.fetch || fetch;
  const now = opts.now || Date.now;
  const mem = new Map();
  async function tickers(coinId) {
    if (!enabled || !coinId || !/^[a-z0-9._-]{1,100}$/i.test(coinId)) return null;
    const hit = mem.get(coinId);
    if (hit && now() - hit.t < TTL) return hit.p;
    const p = (async () => {
      const res = await doFetch(base + '/coins/' + encodeURIComponent(coinId) + '/tickers?depth=true&order=volume_desc', { headers: { accept: 'application/json', 'x-cg-pro-api-key': key }, signal: AbortSignal.timeout(15000) });
      if (res.status === 404) return [];
      if (!res.ok) { const e = new Error('CoinGecko exchanges answered ' + res.status); e.status = res.status; throw e; }
      const j = await res.json();
      return Array.isArray(j.tickers) ? j.tickers : [];
    })();
    mem.set(coinId, { t: now(), p });
    if (mem.size > 100) mem.delete(mem.keys().next().value);
    p.catch(() => mem.delete(coinId));
    return p;
  }
  return { enabled, tickers, venues: async (coinId, refPrice) => pickVenues(await tickers(coinId), { refPrice, coinId }) };
}

module.exports = { makeCex, pickVenues, cexSell, summarise, coinIdFor, NATIVE_COIN_ID, TAKER_FEE, MAX_IMPACT, QUOTES, DEPTH_VOL_CAP, OUTLIER_DEPTH_X };
