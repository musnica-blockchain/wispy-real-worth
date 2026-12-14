'use strict';
// Coin page: one overlay, fetched lazily when a coin is opened. Plain script, shares globals with app.js.
const CH_TABS = [['1D', '1d', 96], ['1W', '1w', 84], ['1M', '1m', 120], ['1Y', '1y', 120], ['Max', 'max', 160]];
const coinPg = { h: null, tf: 1, hist: null, histFor: '', sig: '', root: null, last: null };

function amtText(n) {
  if (!(n > 0)) return '0';
  if (n >= 1000) return Math.round(n).toLocaleString('en-US');
  return String(+n.toPrecision(5));
}

function ensureCoinRoot() {
  if (coinPg.root) return coinPg.root;
  const root = el('div', 'coinpg');
  root.id = 'coinpg';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.addEventListener('click', (e) => { if (e.target === root) closeCoin(); });
  let y0 = null;
  root.addEventListener('touchstart', (e) => {
    const card = root.firstChild;
    y0 = card && card.scrollTop <= 0 ? e.touches[0].clientY : null;
  }, { passive: true });
  root.addEventListener('touchend', (e) => {
    if (y0 != null && e.changedTouches[0].clientY - y0 > 90) closeCoin();
    y0 = null;
  }, { passive: true });
  document.body.append(root);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCoin(); });
  coinPg.root = root;
  return root;
}

function closeCoin() {
  if (!coinPg.root || coinPg.root.hidden) return;
  coinPg.root.hidden = true;
  document.body.classList.remove('coin-open');
  coinPg.h = null;
}

function openCoin(h) {
  const root = ensureCoinRoot();
  coinPg.h = h;
  coinPg.hist = null;
  coinPg.histFor = '';
  coinPg.sig = '';
  root.hidden = false;
  document.body.classList.add('coin-open');
  renderCoin();
  loadHist();
  const b = root.querySelector('.coinpg-close');
  if (b) b.focus();
}

function coinRefresh() {
  if (coinPg.h && coinPg.root && !coinPg.root.hidden) renderCoin();
}

async function loadHist() {
  const h = coinPg.h;
  if (!h) return;
  const tab = CH_TABS[coinPg.tf];
  const tag = rowKey(h) + '|' + tab[0];
  coinPg.histFor = tag;
  coinPg.hist = null;
  drawChart();
  let r = null;
  try {
    r = await api('/api/history?network=' + encodeURIComponent(h.network || 'solana') + '&mint=' + encodeURIComponent(h.mint) + '&tf=' + tab[1] + '&points=' + tab[2]);
  } catch (e) { r = { ok: false, points: [] }; }
  if (coinPg.histFor !== tag) return;
  coinPg.hist = r && r.ok && Array.isArray(r.points) && r.points.length > 1 ? r.points : [];
  drawChart();
}

function numBox(label, big, sub, cls) {
  const b = el('div', 'cp-num');
  b.append(el('div', 'm-stat-label', label), el('div', 'cp-big' + (cls ? ' ' + cls : ''), big));
  if (sub) b.append(el('div', 'cp-sub', sub));
  return b;
}

function renderCoin() {
  const h = coinPg.h;
  const root = coinPg.root;
  if (!h || !root) return;
  const t = tokenFor(h);
  const ok = !!(t && t.ok);
  const cash = h.kind === 'cash';
  const sig = JSON.stringify([rowKey(h), t ? [t.ok, t.real, !!t.__error] : 0]);
  if (sig === coinPg.sig) return;
  coinPg.sig = sig;

  const card = el('div', 'coinpg-card');
  const top = el('div', 'coinpg-top');
  const id = el('div', 'coin-id');
  id.append(makeLogo(h), el('span', 'coinpg-name', h.name || h.symbol || 'Unknown'));
  const sym = h.symbol && h.name && h.symbol !== h.name ? el('span', 'cp-sym', h.symbol) : null;
  if (sym) id.append(sym);
  const ch = chainLabel(h);
  if (ch) id.append(el('span', 'chain-tag', ch));
  const close = el('button', 'btn-ghost coinpg-close', 'Close');
  close.type = 'button';
  close.addEventListener('click', closeCoin);
  top.append(id, close);
  card.append(top);

  const shown = ok ? t.shown : h.shown;
  const real = cash ? h.shown : ok ? t.real : null;
  const nums = el('div', 'cp-nums');
  nums.append(numBox('Holds', amtText(h.amount) + ' ' + (h.symbol || ''), usd(shown)));
  if (real != null) {
    nums.append(numBox('Can sell now', usd(real), '', 'real'));
    const lose = Math.max(0, shown - real);
    const pct = shown > 0 ? (100 * lose) / shown : 0;
    nums.append(numBox('You lose now', lose >= 0.005 ? '−' + usd(lose) : '$0', lose >= 0.005 ? lossPctFmt(pct) : '', lose >= 0.005 ? 'loss' : 'muted'));
  } else if (!t && h.check) {
    nums.append(numBox('Can sell now', 'Checking', '', 'muted'), numBox('You lose now', '–', '', 'muted'));
  } else {
    nums.append(numBox('Can sell now', 'No data', '', 'muted'), numBox('You lose now', '–', '', 'muted'));
  }
  card.append(nums);

  if (ok && t.why && Array.isArray(t.why.reasons) && t.why.reasons.length) {
    const wl = el('div', 'cp-why');
    for (const r of t.why.reasons.slice(0, 5)) {
      const good = r.code === 'ok' || r.code === 'exchange-depth';
      const line = el('div', 'cp-why-line ' + (good ? 'good' : 'bad'));
      line.append(el('span', 'cp-dot'), el('span', null, r.text));
      wl.append(line);
    }
    card.append(el('h3', 'cp-h', 'Why'), wl);
  } else if (!ok && t && t.why && t.why.reasons && t.why.reasons.length) {
    const wl = el('div', 'cp-why');
    for (const r of t.why.reasons) { const line = el('div', 'cp-why-line bad'); line.append(el('span', 'cp-dot'), el('span', null, r.text)); wl.append(line); }
    card.append(el('h3', 'cp-h', 'Why'), wl);
  }

  if (ok && !cash) {
    const v = t.venues || {};
    const tot = (v.cexUsd || 0) + (v.dexUsd || 0);
    const row = el('div', 'cp-nums cp-nums2');
    if (tot > 0) {
      const exNames = t.cex && Array.isArray(t.cex.exchanges) ? t.cex.exchanges.filter((e) => e.soldUsd > 0).slice(0, 3).map((e) => e.name).join(', ') : '';
      row.append(numBox('Exchanges', Math.round((100 * v.cexUsd) / tot) + '%', exNames), numBox('On-chain', Math.round((100 * v.dexUsd) / tot) + '%', ''));
    }
    const nf = t.networkFee;
    row.append(numBox('Network fee', nf && nf.nowUsd != null ? usd(nf.nowUsd) : 'No data', '', nf && nf.nowUsd != null ? '' : 'muted'));
    card.append(row);
    if (t.proof && t.proof.status === 'ok' && (h.network || 'solana') === 'solana') {
      const p = el('div', 'cp-line');
      p.append(el('span', null, 'Checked with Jupiter'), el('span', 'cp-mono', usd(t.proof.jupiterUsd)));
      card.append(p);
    }
  }
  if (h.pnl && h.pnl.costUsd > 0) {
    const p = el('div', 'cp-line');
    p.append(el('span', null, 'Paid'), el('span', 'cp-mono', usd(h.pnl.costUsd)));
    card.append(p);
  }

  // chart
  card.append(el('h3', 'cp-h', "Value of today's holding"));
  const tabs = el('div', 'seg cp-tabs');
  tabs.setAttribute('role', 'group');
  CH_TABS.forEach((x, i) => {
    const b = el('button', null, x[0]);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(i === coinPg.tf));
    b.addEventListener('click', () => {
      coinPg.tf = i;
      for (const o of tabs.children) o.setAttribute('aria-pressed', String(o === b));
      loadHist();
    });
    tabs.append(b);
  });
  card.append(tabs);
  const chart = el('div', 'cp-chart');
  chart.id = 'cp-chart';
  card.append(chart);

  // this coin in chunks
  const plan = ok && t.plan ? t.plan : null;
  if (plan && !cash) {
    const keys = cpKeys(plan);
    // same option as the wallet-level controls: the plan rate the selection landed on, else the nearest one this coin has
    const want = cp.sel && cp.sel.rate != null ? +cp.sel.rate : null;
    let k = null;
    if (want != null && keys.length) k = keys.reduce((x, y) => (Math.abs(+y - want) < Math.abs(+x - want) ? y : x));
    else if (want == null && cp.sel) k = null; // wallet selection is "sell everything now": no chunk plan to show
    else k = keys.includes(cp.rate) ? cp.rate : keys[Math.floor(keys.length / 2)] || null;
    card.append(el('h3', 'cp-h', 'Sell in chunks'));
    const ch2 = el('div', 'cp-nums');
    if (k) {
      const p = plan[k];
      ch2.append(numBox('Days to sell', cpDaysWord(p.days), ''), numBox('You keep in ' + cpDaysWord(p.days), usd(p.chunkedRealUsd), '', 'real'), numBox('You lose in ' + cpDaysWord(p.days), p.lossUsd >= 0.005 ? '−' + usd(p.lossUsd) : '$0', '', p.lossUsd >= 0.005 ? 'loss' : 'muted'));
    } else {
      ch2.append(numBox('Days to sell', want == null && cp.sel ? 'Today' : 'No data', '', 'muted'));
    }
    card.append(ch2);
  }

  root.replaceChildren(card);
  drawChart();
  queueFit();
}

function drawChart() {
  const box = document.getElementById('cp-chart');
  const h = coinPg.h;
  if (!box || !h) return;
  const pts = coinPg.hist;
  box.replaceChildren();
  if (pts == null) { box.append(el('div', 'cp-chart-msg', 'Loading')); return; }
  if (!pts.length) { box.append(el('div', 'cp-chart-msg', 'No data')); return; }
  const lastPx = pts[pts.length - 1].c;
  if (h.price > 0 && lastPx > 0 && (lastPx / h.price > 2 || lastPx / h.price < 0.5)) { box.append(el('div', 'cp-chart-msg', 'No data')); return; }
  const W = 600; const H = 190; const P = 6;
  const vals = pts.map((p) => p.c * h.amount);
  const lo = Math.min(...vals); const hi = Math.max(...vals);
  const span = hi - lo || Math.abs(hi) * 0.01 || 1;
  const t0 = pts[0].t; const t1 = pts[pts.length - 1].t || t0 + 1;
  const X = (i) => P + ((pts[i].t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const Y = (v) => H - P - ((v - lo) / span) * (H - 2 * P);
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = mk('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', role: 'img', 'aria-label': "Value of today's holding" });
  const up = vals[vals.length - 1] >= vals[0];
  const d = vals.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('');
  svg.append(mk('path', { d, fill: 'none', stroke: up ? '#3DDC97' : '#E5432F', 'stroke-width': '2', 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' }));
  const cur = mk('line', { x1: 0, x2: 0, y1: 0, y2: H, stroke: '#8D8898', 'stroke-width': '1', 'vector-effect': 'non-scaling-stroke', visibility: 'hidden' });
  svg.append(cur);
  const read = el('div', 'cp-read');
  const fmtT = (s) => { const dt = new Date(s * 1000); return dt.getDate() + ' ' + MONTHS[dt.getMonth()] + ' ' + dt.getFullYear() + (CH_TABS[coinPg.tf][1] === '1d' || CH_TABS[coinPg.tf][1] === '1w' ? ' ' + String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0') : ''); };
  const last = () => { read.textContent = usd(vals[vals.length - 1]) + ' · ' + fmtT(pts[pts.length - 1].t); };
  last();
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    const tx = t0 + fx * (t1 - t0);
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].t - tx) < Math.abs(pts[best].t - tx)) best = i;
    cur.setAttribute('x1', X(best)); cur.setAttribute('x2', X(best)); cur.setAttribute('visibility', 'visible');
    read.textContent = usd(vals[best]) + ' · ' + fmtT(pts[best].t);
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', () => { cur.setAttribute('visibility', 'hidden'); last(); });
  box.append(read, svg);
}
