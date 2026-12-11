'use strict';
// Plain browser script: no framework, no keys. Talks only to our own /api/wallet and /api/token.
const $ = (id) => document.getElementById(id);
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
// Sample wallets (public/samples/index.json): addresses an organisation publishes itself, or program-owned vaults. Never a private person's wallet.
let SAMPLES = [];
const state = { wallet: null, rows: new Map(), pct: 10, sort: 'value', run: 0 };

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function link(label, url) { const a = el('a', null, label); a.href = url; a.target = '_blank'; a.rel = 'noopener'; return a; }

// ---- number formats (all plain text, JetBrains Mono in CSS) ----
function usd(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  if (a >= 1) return '$' + n.toFixed(2);
  if (a >= 0.01) return '$' + n.toFixed(2);
  return a === 0 ? '$0' : '<$0.01';
}
function priceUsd(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  if (a >= 1) return '$' + n.toFixed(2);
  if (a >= 0.01) return '$' + n.toFixed(4);
  if (a === 0) return '$0';
  return '$' + n.toPrecision(3);
}
function qty(n) {
  if (n >= 1e15) return n.toExponential(2).replace('e+', ' × 10^');
  if (n >= 1e12) return (n / 1e12).toFixed(2) + 'T';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1000) return Math.round(n).toLocaleString('en-US');
  if (n >= 1) return n.toFixed(2);
  return n.toPrecision(3);
}
const pc = (n, d = 1) => (n >= 10 ? Math.round(n) + '%' : n.toFixed(d) + '%');
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + pc(Math.abs(n));
const ratioColor = (r) => (r >= 0.95 ? 'var(--mint)' : r >= 0.7 ? 'var(--amber)' : 'var(--rose)');
const daysText = (d) => (d <= 1 ? 'about a day' : d > 365 ? 'more than a year' : d + ' days');
const daysColor = (d) => (d <= 1 ? 'var(--mint)' : d <= 7 ? 'var(--amber)' : 'var(--rose)');
const clock = (iso) => new Date(iso).toUTCString().slice(17, 25) + ' UTC';

// ---- result rendering ----
function logo(r) {
  if (r.image && /^https:\/\//.test(r.image)) {
    const i = el('img', 'logo'); i.src = r.image; i.alt = ''; i.width = 40; i.height = 40; i.referrerPolicy = 'no-referrer'; i.loading = 'lazy';
    i.onerror = () => i.replaceWith(el('div', 'ph')); return i;
  }
  return el('div', 'ph');
}

function shownSpan(v) { const sp = el('span', null, 'Shown '); sp.append(Object.assign(el('b'), { textContent: usd(v) })); return sp; }
function planFor(t) { return t && t.plan ? t.plan[state.pct] : null; }

function card(h) {
  const t = state.rows.get(h.mint); // the estimate, once it arrived
  const c = el('article', 'coin' + (h.kind === 'cash' ? ' cash' : '') + (!t && h.kind !== 'cash' ? ' pending' : ''));
  c.dataset.mint = h.mint;
  const top = el('div', 'top');
  top.append(logo(h));
  const shortMint = h.kind === 'cash' ? '' : ' · ' + h.mint.slice(0, 4) + '…' + h.mint.slice(-4);
  const nm = el('div', 'nm'); nm.append(el('b', null, h.symbol || h.name || 'Unknown'), el('small', null, qty(h.amount) + ' · ' + priceUsd(h.price) + ' each' + shortMint));
  top.append(nm);
  const real = el('div', 'real');
  real.append(el('div', 'v', ''), el('div', 'l', 'real worth'));
  top.append(real); c.append(top);

  const meter = el('div', 'meter'); meter.append(el('i')); c.append(meter);
  const line = el('div', 'line'); c.append(line);
  const v = real.firstChild;

  if (h.kind === 'cash') {
    v.textContent = usd(h.shown); c.style.setProperty('--c', 'var(--mint)'); meter.firstChild.style.setProperty('--w', '100%');
    line.append(el('span', null, 'Cash-like, no sale needed. Shown value equals real worth.'));
    return c;
  }
  if (!t) {
    v.append(el('span', 'skel'));
    line.append(shownSpan(h.shown));
    if (!h.check) { v.textContent = '–'; line.append(el('span', null, h.shown < 1 ? 'Too small to check (under $1)' : 'Not checked (outside the 12 biggest)')); c.classList.remove('pending'); }
    else line.append(el('span', null, 'Reading pools and trades…'));
    return c;
  }
  if (t.__error) {
    c.classList.add('fail'); v.textContent = '–';
    line.append(shownSpan(h.shown), el('span', null, t.__error));
    const b = el('button', 'retry', 'Try again'); b.type = 'button'; b.addEventListener('click', () => { state.rows.delete(h.mint); renderAll(); checkOne(h, state.run); }); line.append(b);
    return c;
  }
  if (!t.ok) {
    c.classList.add('fail'); v.textContent = '–';
    line.append(shownSpan(h.shown), el('span', null, t.reason));
    if (t.proof && t.proof.status === 'ok') line.append(el('span', null, 'Jupiter would pay about ' + usd(t.proof.jupiterUsd) + ' for it today.'));
    return c;
  }
  const ratio = t.shown > 0 ? t.real / t.shown : 1;
  c.style.setProperty('--c', ratioColor(ratio));
  v.textContent = usd(t.real);
  meter.firstChild.style.setProperty('--w', Math.max(1, Math.round(ratio * 100)) + '%');
  line.append(shownSpan(t.shown));
  const gapEl = el('span', 'gap'); gapEl.append(Object.assign(el('b'), { textContent: t.haircutPct < 0.05 ? '0%' : '−' + pc(t.haircutPct) }), document.createTextNode(' lost to fees and price impact'));
  line.append(gapEl);
  if (h.pnl && h.pnl.costUsd > 0) {
    const pn = el('p', 'exit cost'); pn.append(document.createTextNode('Bought for about '), Object.assign(el('b'), { textContent: usd(h.pnl.costUsd) }), document.createTextNode(' (average buy ' + priceUsd(h.pnl.avgBuyUsd) + ') · shown ' + usd(t.shown) + ' · real worth ' + usd(t.real) + ' · CoinGecko wallet PnL')); c.append(pn);
  }

  const p = planFor(t);
  const ex = el('p', 'exit');
  if (p) {
    ex.append(document.createTextNode('Days to exit at ' + state.pct + '% of daily volume' + (t.volume7 ? ' (7-day average)' : '') + ': '));
    const b = el('b', null, daysText(p.days)); b.style.setProperty('--cx', daysColor(p.days)); ex.append(b);
    if (p.days > 1) ex.append(document.createTextNode(' (up to ' + usd(p.perDayUsd) + ' a day)'));
    if (p.days > 365) ex.append(document.createTextNode('. The pools trade very little compared with this position.'));
  } else ex.append(document.createTextNode('Days to exit: no trading volume found, so no estimate.'));
  c.append(ex);

  if (t.flags.length) { const ul = el('ul', 'flags'); for (const f of t.flags) ul.append(el('li', f.level === 'watch' ? 'watch' : '', f.text)); c.append(ul); }

  const d = el('details', 'more'); d.append(el('summary', null, 'How we got this number'));
  const dl = el('dl');
  const row = (k, val) => { dl.append(el('dt', null, k), el('dd', null, val)); };
  row('Fees and hops', t.feesPct < 0.005 ? '0%' : pc(t.feesPct, 2));
  row('Price impact of this size', t.impactPct < 0.005 ? '0%' : pc(t.impactPct, 2));
  const big = t.split.filter((x) => x.share >= 0.01).sort((a, b) => b.share - a.share);
  row('Pools used', t.pools + (t.pools === 1 ? ' pool' : ' pools') + (big.length ? ': ' + big.slice(0, 3).map((x) => x.dex + ' ' + Math.round(x.share * 100) + '%').join(', ') + (big.length > 3 ? ' and ' + (big.length - 3) + ' more' : '') : ''));
  row('Pool money we can see', usd(t.liquidity));
  row('Volume, last 24 h', usd(t.volume24));
  if (t.volume7) row('Volume, daily average of ' + t.volume7Days + ' days', usd(t.volume7));
  d.append(dl);
  if (p && p.days > 1 && p.chunkedRealUsd != null) d.append(el('p', null, 'Simulation, not advice: if you sold over ' + p.days + ' days (up to ' + usd(p.perDayUsd) + ' a day) and the pools stayed as they are now, you would receive about ' + usd(p.chunkedRealUsd) + ' instead of ' + usd(t.real) + '. Prices and pools change every day.'));
  c.append(d);

  const pr = t.proof;
  if (pr && pr.status === 'ok' && pr.errPct != null) {
    const w = el('p', 'exit'); w.append(document.createTextNode('Jupiter live quote for the same sale: '), Object.assign(el('b'), { textContent: usd(pr.jupiterUsd) }), document.createTextNode(' · our miss ' + signed(pr.errPct))); c.append(w);
  }
  return c;
}

function renderList() {
  const list = $('list'); list.replaceChildren();
  const rows = state.wallet.holdings.slice();
  const key = (h) => { const t = state.rows.get(h.mint); return t && t.ok && t.shown > 0 ? t.real / t.shown : 2; };
  if (state.sort === 'trapped') rows.sort((a, b) => key(a) - key(b) || b.shown - a.shown);
  for (const h of rows) list.append(card(h));
  const c = state.wallet.counts;
  const parts = [];
  if (c.unpriced > 0) parts.push(c.unpriced + ' token' + (c.unpriced === 1 ? '' : 's') + ' with no CoinGecko price (not counted, often spam airdrops or NFTs)');
  if (c.lookedAt < c.coins) parts.push('priced the first ' + c.lookedAt + ' of ' + c.coins + ' tokens held');
  $('more').textContent = parts.join('. ') + (parts.length ? '.' : '');
}

function renderTotals() {
  const w = state.wallet; const box = $('totals'); box.replaceChildren();
  let shown = 0; let real = 0; let done = 0; let settled = 0; let want = 0; let longest = 0; let small = 0; let smallN = 0; let skipped = 0; let skippedN = 0; let noPlanN = 0;
  for (const h of w.holdings) {
    if (h.kind === 'cash') { shown += h.shown; real += h.shown; continue; }
    if (!h.check) { small += h.shown; smallN++; continue; }
    want++;
    const t = state.rows.get(h.mint);
    if (!t) continue;
    settled++;
    if (t.ok) {
      done++; shown += t.shown; real += t.real;
      const p = planFor(t);
      if (p) { if (p.days > longest) longest = p.days; } else noPlanN++;
    } else { skipped += h.shown; skippedN++; }
  }
  const allSettled = settled === want;
  const tot = (cls, l, v, s) => { const d = el('div', 'tot ' + cls); d.append(el('div', 'l', l), el('div', 'v', v), el('div', 's', s)); return d; };
  const ratio = shown > 0 ? real / shown : 1;
  const a = tot('', 'Shown value', usd(shown), 'amount × price');
  const b = tot('real', 'Real worth if sold today', usd(real), !allSettled ? 'so far: ' + settled + ' of ' + want + ' coins checked' : 'estimated, after fees and price impact');
  if (allSettled || done > 0) b.style.setProperty('--c', ratioColor(ratio));
  const gap = shown - real;
  const ready = allSettled || done > 0;
  const g = tot('', 'Gap', ready ? (gap < 0.005 ? '$0' : '−' + usd(gap)) : '–', ready && shown > 0 ? (ratio >= 0.9995 ? 'nothing lost' : '−' + pc(100 * (1 - ratio)) + ' of the shown value') : '');
  box.append(a, b, g);
  const f = el('div', 'full');
  const exitSummary = !allSettled ? 'working…'
    : longest ? daysText(longest) + ' at ' + state.pct + '% of daily volume.' + (noPlanN ? ' (' + noPlanN + ' coin' + (noPlanN === 1 ? '' : 's') + ' had no volume data.)' : '')
    : noPlanN ? 'no trading volume found, so no estimate.'
    : want === 0 ? 'no sale needed (cash only).'
    : done === 0 ? 'unavailable.'
    : 'no coin needs more than a day.';
  f.append(Object.assign(el('b'), { textContent: 'Longest exit: ' }), document.createTextNode(exitSummary));
  if (smallN) f.append(document.createTextNode(' Not included: ' + smallN + ' small or unchecked coin' + (smallN === 1 ? '' : 's') + ' (shown ' + usd(small) + ').'));
  if (skippedN) f.append(document.createTextNode(' Could not estimate: ' + skippedN + ' coin' + (skippedN === 1 ? '' : 's') + ' (shown ' + usd(skipped) + ').'));
  if (w.counts.reservedSol > 0) f.append(document.createTextNode(' ' + w.counts.reservedSol + ' SOL of the native SOL is kept back for network fees and rent and is not counted.'));
  box.append(f);
}

function renderProof() {
  const box = $('proof'); box.replaceChildren();
  const items = [];
  for (const h of state.wallet.holdings) { const t = state.rows.get(h.mint); if (t && t.proof && t.kind !== 'cash') items.push({ h, t }); }
  const hd = el('div', 'pr h'); for (const x of ['Coin and sale', 'Our estimate', 'Jupiter quote', 'Our miss']) hd.append(el('span', x === 'Coin and sale' ? '' : 'm', x)); box.append(hd);
  const errs = [];
  for (const { h, t } of items) {
    const p = t.proof; const r = el('div', 'pr');
    const c = el('span', 'c', (h.symbol || h.name || 'Unknown') + ' · ' + qty(t.amount != null ? t.amount : h.amount)); r.append(c);
    const est = el('span', 'm', t.ok ? usd(t.real) : '–'); est.dataset.l = 'Our estimate';
    const jq = el('span', 'm', p.status === 'ok' ? usd(p.jupiterUsd) : '–'); jq.dataset.l = 'Jupiter quote';
    const er = el('span', 'e', p.status === 'ok' && p.errPct != null ? signed(p.errPct) : '–'); er.dataset.l = 'Our miss';
    if (p.status === 'ok' && p.errPct != null) { errs.push(Math.abs(p.errPct)); er.style.setProperty('--c', Math.abs(p.errPct) <= 5 ? 'var(--mint)' : Math.abs(p.errPct) <= 15 ? 'var(--amber)' : 'var(--rose)'); }
    r.append(est, jq, er);
    const note = p.status === 'ok' ? (p.errPct != null && p.errPct < -5 ? 'Jupiter pays more: it also uses market makers CoinGecko does not track, so our number is a floor here.' : p.errPct != null && p.errPct > 5 ? 'Our estimate is above the live quote: the sale may be bigger than the pools can absorb, or the market moved since the pool data. The live quote is the better number.' : '') + (p.route && p.route.length ? ' Route: ' + [...new Set(p.route.map((x) => x.label))].filter(Boolean).join(', ') + ' · quoted ' + clock(p.quotedAt) : '')
      : p.status === 'no-route' ? 'Jupiter finds no route for this sale right now.' : 'The Jupiter quote was not available, so this one is not audited.';
    if (note.trim()) r.append(el('span', 'wide', note.trim()));
    box.append(r);
  }
  const n = $('proofnote'); n.replaceChildren();
  if (errs.length) {
    const s = errs.slice().sort((a, b) => a - b); const med = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    n.append(document.createTextNode('This wallet: median miss ' + pc(med, 2) + ' over ' + errs.length + ' quote' + (errs.length === 1 ? '' : 's') + ', worst ' + pc(s[s.length - 1]) + '. In our own test on 135 sales of 44 coins the median miss was 0.7% and the worst 29% (big sales in mid-size coins, where Jupiter uses liquidity CoinGecko cannot see). Sales bigger than all the pool money are outside that test: there our number is a ceiling, not a promise. The method and the numbers are in the README.'));
  } else n.textContent = 'Quotes appear here as each coin is checked.';
}

function renderAll() { if (!state.wallet) return; renderTotals(); renderList(); renderProof(); }

// ---- data loading ----
async function api(url) {
  const res = await fetch(url); let body = {};
  try { body = await res.json(); } catch (e) { /* non-JSON error page */ }
  if (!res.ok) { const e = new Error(body.error || 'Something went wrong.'); e.status = res.status; throw e; }
  return body;
}
async function checkOne(h, run) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const t = await api('/api/token?mint=' + h.mint + '&raw=' + h.raw + '&decimals=' + h.decimals);
      if (run !== state.run) return; state.rows.set(h.mint, t); return renderAll();
    } catch (e) {
      if (run !== state.run) return;
      if (attempt < 2 && (e.status === 429 || e.status === 502 || !e.status)) { await new Promise((r) => setTimeout(r, 5000)); continue; }
      state.rows.set(h.mint, { __error: e.message }); return renderAll();
    }
  }
}
function present(w, address) {
  $('who').textContent = address + ' '; $('who').append(link('Solscan ↗', 'https://solscan.io/account/' + address));
  const cr = $('credit'); cr.replaceChildren(document.createTextNode('Wallet read ' + clock(w.fetchedAt) + '. Data by '), link('CoinGecko API', 'https://www.coingecko.com/en/api'), document.createTextNode('.'));
  show('result'); renderAll();
  document.title = 'Real worth of ' + address.slice(0, 4) + '…' + address.slice(-4) + ' · Real Worth by Wispy';
}
// A recorded sample opens at once (real answers saved earlier, labelled as such); "Run it live now" does the real look-up.
async function loadSample(s, push = true) {
  $('err').textContent = '';
  let rec = null;
  try { rec = await api('/samples/' + s.address + '.json'); } catch (e) { /* not recorded: fall back to a live look-up */ }
  if (!rec || !rec.wallet) return loadWallet(s.address, push);
  state.run++; state.wallet = rec.wallet; state.rows = new Map(Object.entries(rec.tokens || {}));
  $('addr').value = s.address; present(rec.wallet, s.address);
  const box = $('rec'); box.replaceChildren(document.createTextNode('Recorded sample from ' + clock(rec.recordedAt).replace(' UTC', '') + ' UTC on ' + new Date(rec.recordedAt).toISOString().slice(0, 10) + ': real answers saved earlier so it opens at once. Prices have moved since, and the Jupiter quotes are from that time. '));
  const b = el('button', 'retry', 'Run it live now'); b.type = 'button'; b.addEventListener('click', () => { b.disabled = true; b.textContent = 'Reading live wallet…'; loadWallet(s.address); }); box.append(b); box.hidden = false;
  if (push) history.pushState({ sample: s.id }, '', '?sample=' + s.id);
}
async function loadWallet(address, push = true) {
  address = address.trim(); $('err').textContent = '';
  if (!ADDR.test(address)) { $('err').textContent = 'That does not look like a Solana wallet address. It is 32 to 44 letters and numbers.'; return; }
  $('addr').value = address; $('btn').disabled = true; $('btn').textContent = 'Reading the wallet…';
  const run = ++state.run;
  try {
    const w = await api('/api/wallet?address=' + encodeURIComponent(address));
    if (run !== state.run) return;
    $('rec').hidden = true;
    if (w.empty || !w.holdings.length) throw new Error(w.empty ? 'That wallet holds no coins right now.' : 'None of the coins in that wallet have a CoinGecko price.');
    state.wallet = w; state.rows = new Map();
    present(w, address);
    if (push) history.pushState({ address }, '', '?wallet=' + address);
    // two at a time: the server paces CoinGecko itself, this keeps the table filling steadily
    const queue = w.holdings.filter((h) => h.check); let i = 0;
    await Promise.all([0, 1].map(async () => { while (i < queue.length) { const h = queue[i++]; await checkOne(h, run); } }));
  } catch (e) {
    if (run !== state.run) return;
    $('err').textContent = e.message; show('start');
  } finally { if (run === state.run) { $('btn').disabled = false; $('btn').textContent = 'Show real worth'; } }
}

function show(which) { $('start').hidden = which !== 'start'; $('result').hidden = which !== 'result'; if (which === 'start') document.title = 'Real Worth by Wispy'; }

for (const b of document.querySelectorAll('[data-pct]')) b.addEventListener('click', () => { state.pct = +b.dataset.pct; for (const x of document.querySelectorAll('[data-pct]')) x.setAttribute('aria-pressed', String(x === b)); renderAll(); });
for (const b of document.querySelectorAll('[data-sort]')) b.addEventListener('click', () => { state.sort = b.dataset.sort; for (const x of document.querySelectorAll('[data-sort]')) x.setAttribute('aria-pressed', String(x === b)); renderAll(); });
$('form').addEventListener('submit', (e) => { e.preventDefault(); loadWallet($('addr').value); });
$('back').addEventListener('click', () => { state.run++; history.pushState({}, '', location.pathname); show('start'); });
function fromUrl() {
  const q = new URLSearchParams(location.search); const a = q.get('wallet'); const id = q.get('sample');
  const s = id && SAMPLES.find((x) => x.id === id);
  if (a) loadWallet(a, false); else if (s) loadSample(s, false); else { state.run++; show('start'); }
}
window.addEventListener('popstate', fromUrl);
(async () => {
  try { SAMPLES = await api('/samples/index.json'); } catch (e) { SAMPLES = []; }
  for (const s of SAMPLES) { const b = el('button'); b.type = 'button'; b.append(document.createTextNode(s.label), el('small', null, s.note)); b.addEventListener('click', () => loadSample(s)); $('samples').append(b); }
  if (location.search) fromUrl();
})();
