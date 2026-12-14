'use strict';
// Plain browser script: no framework, no inline styles/HTML, talks only to /api/wallet, /api/token, and /samples/*.
const $ = (id) => document.getElementById(id);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CHAIN_LABELS = {
  eth: 'Ethereum',
  base: 'Base',
  arbitrum: 'Arbitrum',
  bsc: 'BNB',
  polygon_pos: 'Polygon',
  optimism: 'Optimism',
  avax: 'Avalanche', linea: 'Linea', zksync: 'zkSync', unichain: 'Unichain', 'world-chain': 'World Chain', hyperevm: 'HyperEVM', monad: 'Monad', stable: 'Stable', robinhood: 'Robinhood', arc: 'Arc'
};

let SAMPLES = [];
const state = {
  wallet: null,
  address: '',
  recordedAt: null,
  sampleId: null,
  rows: new Map(),
  expanded: new Set(),
  pct: 10,
  sort: 'value',
  run: 0,
  revealedDesktop: new Set(),
  revealedCards: new Set(),
  observers: [],
  activeCard: 0
};

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function reducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function isMobile() {
  return window.innerWidth < 640;
}

function rowKey(h) {
  return (h.network || 'solana') + ':' + h.mint;
}

function tokenFor(h) {
  return state.rows.get(rowKey(h)) || state.rows.get(h.mint) || null;
}

function chainLabel(h) {
  const net = h.network || 'solana';
  if (net === 'solana') return '';
  return CHAIN_LABELS[net] || net;
}

function shortAddr(a) {
  if (!a || a.length <= 12) return a || '';
  return a.slice(0, 6) + '…' + a.slice(-4);
}

function savedLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Saved';
  return 'Saved ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
}

// ---- Number formatting ----
function usd(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1000) return '$' + Math.round(a).toLocaleString('en-US');
  if (a >= 0.01) return '$' + a.toFixed(2);
  return a === 0 ? '$0' : '<$0.01';
}

function lossUsd(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  return n < 0.005 ? '$0' : '−' + usd(n);
}

function pctFmt(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  if (n < 0.05) return '0%';
  if (n >= 10) return Math.round(n) + '%';
  return n.toFixed(1) + '%';
}

function lossPctFmt(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  return n < 0.05 ? '0%' : '−' + pctFmt(n);
}

function daysText(days, hasPlan, isCashOnly) {
  if (isCashOnly) return '0 days';
  if (!hasPlan) return 'No data';
  if (days > 90) return '90+ days';
  if (days <= 1) return '1 day';
  return days + ' days';
}

function coinDaysCell(h, t) {
  if (h.kind === 'cash') return '–';
  if (!t || !t.ok) return '–';
  const p = t.plan ? t.plan[String(state.pct)] : null;
  if (!p || !p.days) return '–';
  if (p.days > 90) return '90+';
  return String(p.days);
}

function coinDaysFull(h, t) {
  if (h.kind === 'cash') return '–';
  if (!t || !t.ok) return '–';
  const p = t.plan ? t.plan[String(state.pct)] : null;
  if (!p || !p.days) return '–';
  if (p.days > 90) return '90+ days';
  return p.days <= 1 ? '1 day' : p.days + ' days';
}

// ---- Stats & Sorting ----
function computeStats(w = state.wallet, rows = state.rows, pct = state.pct) {
  const lookup = (h) => rows.get(rowKey(h)) || rows.get(h.mint) || null;
  let shown = 0;
  let real = 0;
  let keep = 0;
  let maxDays = 0;
  let hasPlan = false;
  let want = 0;
  let settled = 0;
  let done = 0;
  const spans = [];
  let stuck = 0;
  let realSellable = 0;

  for (const h of w.holdings) {
    if (h.kind === 'cash') {
      shown += h.shown;
      real += h.shown;
      keep += h.shown;
      realSellable += h.shown;
      continue;
    }
    if (!h.check) continue;
    want++;
    const t = lookup(h);
    if (!t) continue;
    settled++;
    if (t.ok) {
      done++;
      shown += t.shown;
      real += t.real;
      const p = t.plan ? t.plan[String(pct)] : null;
      if (p && p.days > 0) {
        hasPlan = true;
        spans.push({ days: p.days, usd: t.shown });
      }
      if (p && p.days > 0 && p.days <= 90) {
        keep += p.chunkedRealUsd != null ? p.chunkedRealUsd : t.real;
        realSellable += t.real;
      } else {
        stuck += t.shown; // needs more than 90 days (or has no volume): cannot really be sold
      }
    }
  }

  // Days to sell everything that CAN be sold (<= 90 days); coins that would take longer are shown apart as "stuck".
  // Value-weighted: the day by which 95% of the sellable value is sold (a $100 coin must not set the answer).
  const sellable = spans.filter((x) => x.days <= 90).sort((x, y) => x.days - y.days);
  const sellTotal = sellable.reduce((n, x) => n + x.usd, 0);
  let acc = 0;
  for (const x of sellable) { acc += x.usd; maxDays = x.days; if (acc >= 0.95 * sellTotal) break; }
  if (!maxDays && spans.length) maxDays = Math.min(...spans.map((x) => x.days));

  const loss = Math.max(0, shown - real);
  const lossPct = shown > 0 ? (loss / shown) * 100 : 0;
  const realPct = shown > 0 ? Math.max(0, Math.min(100, (real / shown) * 100)) : 0;
  const lossBarPct = shown > 0 ? Math.max(0, Math.min(100, 100 - realPct)) : 0;
  const extra = Math.max(0, keep - realSellable);
  const allSettled = settled === want;
  const isCashOnly = want === 0 && shown > 0;
  const hasLoss = loss >= 0.005;

  return {
    shown,
    real,
    loss,
    lossPct,
    realPct,
    lossBarPct,
    hasLoss,
    keep,
    extra,
    stuck,
    maxDays,
    hasPlan,
    isCashOnly,
    want,
    settled,
    done,
    allSettled
  };
}

function sortedHoldings() {
  const rows = state.wallet.holdings.slice();
  if (state.sort === 'trapped') {
    const rank = (h) => {
      if (h.kind === 'cash') return { tier: 1, loss: 0, pct: 0, shown: h.shown };
      const t = tokenFor(h);
      if (t && t.ok) {
        const loss = Math.max(0, t.shown - t.real);
        return { tier: loss > 0.005 ? 0 : 1, loss, pct: t.haircutPct || 0, shown: t.shown };
      }
      return { tier: 2, loss: -1, pct: -1, shown: h.shown };
    };
    rows.sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra.tier !== rb.tier) return ra.tier - rb.tier;
      if (rb.loss !== ra.loss) return rb.loss - ra.loss;
      if (rb.pct !== ra.pct) return rb.pct - ra.pct;
      return rb.shown - ra.shown;
    });
  } else {
    rows.sort((a, b) => b.shown - a.shown);
  }
  return rows;
}

// ---- Logo helper ----
function makeLogo(h) {
  const letter = (h.symbol || h.name || '?').trim().slice(0, 1);
  const fallback = () => el('span', 'coin-ph', letter);
  if (h.image && /^https:\/\//.test(h.image)) {
    const img = el('img', 'coin-logo');
    img.src = h.image;
    img.alt = '';
    img.width = 28;
    img.height = 28;
    img.referrerPolicy = 'no-referrer';
    img.loading = 'lazy';
    img.onerror = () => img.replaceWith(fallback());
    return img;
  }
  return fallback();
}

// ---- Motion helpers ----
function clearObservers() {
  for (const ob of state.observers) ob.disconnect();
  state.observers = [];
}

// ---- Fit text: a number never overlaps its neighbour or runs off its box ----
// Every number element below keeps a single line (CSS: white-space nowrap, min-width 0). Its box is as wide as the layout allows;
// when the text is wider than the box, the font shrinks to fit (never below FIT_MIN px). A node carrying data-fit="<final text>"
// (set during count-up) is measured with that final text, so the size never jumps while the digits roll.
const FIT_SEL = '.stat-value, .chunks-days, .keep-val, .cell-num, .m-stat-val, .m-chunks-days, .m-top-real, .m-coin-cell-val, .m-coin-extra .v, .detail-v';
const FIT_MIN = 9;

function fitNodes(nodes) {
  const list = nodes.filter((n) => n.isConnected && n.offsetParent !== null);
  for (const n of list) n.style.removeProperty('font-size');
  // numbers that are still counting are measured with their final text (all of them, so neighbours get the right room)
  const rolling = [...document.querySelectorAll('[data-fit]')].map((n) => ({ n, text: n.textContent }));
  for (const r of rolling) r.n.textContent = r.n.dataset.fit;
  const plan = list.map((n) => ({ n, base: parseFloat(getComputedStyle(n).fontSize) || 16, cw: n.clientWidth, sw: n.scrollWidth }));
  const shrunk = [];
  for (const m of plan) {
    if (m.cw > 0 && m.sw > m.cw + 0.5) {
      const size = Math.max(FIT_MIN, Math.floor((m.base * m.cw / m.sw) * 10) / 10 - 0.1);
      m.n.style.setProperty('font-size', size + 'px');
      shrunk.push({ n: m.n, base: m.base, size });
    }
  }
  // font metrics are not perfectly linear: check again and shave a little where it still overflows
  for (const x of shrunk) {
    let guard = 0;
    while (x.n.scrollWidth > x.n.clientWidth + 0.5 && x.size > FIT_MIN && guard++ < 8) {
      x.size = Math.max(FIT_MIN, Math.floor(x.size * 0.96 * 10) / 10);
      x.n.style.setProperty('font-size', x.size + 'px');
    }
  }
  for (const r of rolling) r.n.textContent = r.text;
  return shrunk;
}

function fitAll() {
  const grid = document.querySelector('.summary-grid');
  if (grid) grid.classList.remove('stack');
  const nodes = [...document.querySelectorAll(FIT_SEL)];
  const shrunk = fitNodes(nodes);
  // the three big numbers share one row; when a long value had to shrink a lot, stack them so each gets the full width
  if (grid && shrunk.some((x) => grid.contains(x.n) && x.size < x.base * 0.72)) {
    grid.classList.add('stack');
    fitNodes([...grid.querySelectorAll(FIT_SEL)]);
  }
}

let fitQueued = false;
function queueFit() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => { fitQueued = false; fitAll(); });
}

// Set a number's text and fit it (no animation).
function setNum(node, text) {
  if (!node) return;
  delete node.dataset.fit;
  node.textContent = text;
  if (node.matches(FIT_SEL)) fitNodes([node]);
}

function countUp(node, from, to, duration, fmt, delay, runId) {
  if (!node) return;
  if (reducedMotion() || from === to || !Number.isFinite(to)) {
    setNum(node, fmt(to));
    return;
  }
  node.dataset.fit = fmt(to);
  if (node.matches(FIT_SEL)) fitNodes([node]);
  const startAt = performance.now() + (delay || 0);
  node.textContent = fmt(from);
  function tick(now) {
    if (runId !== state.run) return;
    if (now < startAt) {
      requestAnimationFrame(tick);
      return;
    }
    const p = Math.min(1, (now - startAt) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    node.textContent = fmt(from + (to - from) * eased);
    if (p < 1) requestAnimationFrame(tick);
    else { delete node.dataset.fit; queueFit(); }
  }
  requestAnimationFrame(tick);
}

function schedule(fn, delay, runId) {
  if (reducedMotion() || !delay) {
    if (runId === state.run) fn();
    return;
  }
  setTimeout(() => {
    if (runId === state.run) fn();
  }, delay);
}

function setWorthBar(barEl, keepEl, lossEl, stats, animate, runId) {
  if (!barEl || !keepEl || !lossEl) return;
  const hasBoth = stats.realPct > 0.2 && stats.lossBarPct > 0.2;
  barEl.classList.toggle('has-both', hasBoth);
  if (!animate || reducedMotion()) {
    keepEl.style.setProperty('--keep-w', stats.realPct.toFixed(2) + '%');
    lossEl.style.setProperty('--loss-w', stats.lossBarPct.toFixed(2) + '%');
    return;
  }
  keepEl.style.setProperty('--keep-w', '0%');
  lossEl.style.setProperty('--loss-w', '0%');
  schedule(() => {
    keepEl.style.setProperty('--keep-w', stats.realPct.toFixed(2) + '%');
  }, 880, runId);
  schedule(() => {
    lossEl.style.setProperty('--loss-w', stats.lossBarPct.toFixed(2) + '%');
  }, 1260, runId);
}

function buildChunkBars(container, stats, immediate) {
  container.replaceChildren();
  container.classList.remove('bars-in');
  if (!stats.hasPlan || stats.maxDays <= 0) return;

  const shownCount = Math.min(stats.maxDays, 30);
  for (let i = 0; i < shownCount; i++) {
    const b = el('span', 'chunk-bar');
    b.style.setProperty('--i', String(i));
    container.append(b);
  }
  if (stats.maxDays > 30) {
    const moreText = stats.maxDays > 90 ? '+60+' : '+' + (stats.maxDays - 30);
    container.append(el('span', 'chunk-more', moreText));
  }
  if (immediate || reducedMotion()) {
    container.classList.add('bars-in');
  }
}

function triggerChunkBars(container) {
  if (!container) return;
  if (reducedMotion()) {
    container.classList.add('bars-in');
    return;
  }
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      container.classList.add('bars-in');
    });
  });
}

// ---- Desktop Rendering ----
function renderMetaBar(stats) {
  $('meta-addr').textContent = shortAddr(state.address);
  $('meta-addr').title = state.address;

  const status = $('meta-status');
  if (!stats.allSettled && stats.want > 0) {
    status.textContent = 'Checking ' + stats.settled + ' / ' + stats.want;
    status.hidden = false;
  } else {
    status.hidden = true;
  }

  const pill = $('saved-pill');
  const ref = $('refresh-btn');
  if (state.recordedAt) {
    pill.textContent = savedLabel(state.recordedAt);
    pill.hidden = false;
    ref.hidden = false;
    ref.disabled = false;
    ref.textContent = 'Refresh';
  } else {
    pill.hidden = true;
    ref.hidden = true;
  }
}

function applySummaryDesktop(stats, animate, runId) {
  const lossBox = $('block-summary').querySelector('.stat-loss');
  lossBox.classList.toggle('has-loss', stats.hasLoss);

  if (animate && !reducedMotion()) {
    countUp($('val-shown'), 0, stats.shown, 760, usd, 0, runId);
    countUp($('val-real'), 0, stats.real, 900, usd, 180, runId);
    countUp($('val-loss'), 0, stats.loss, 820, lossUsd, 360, runId);
    countUp($('val-pct'), 0, stats.lossPct, 820, lossPctFmt, 360, runId);
  } else {
    setNum($('val-shown'), usd(stats.shown));
    setNum($('val-real'), usd(stats.real));
    setNum($('val-loss'), lossUsd(stats.loss));
    setNum($('val-pct'), lossPctFmt(stats.lossPct));
  }
  setWorthBar($('worth-bar'), $('worth-keep'), $('worth-loss'), stats, animate, runId);
}

function applyChunksDesktop(stats, animate, runId) {
  const daysNode = $('chunks-days');
  const keepNode = $('chunks-keep');
  const extraNode = $('chunks-extra');
  const barsNode = $('chunk-bars');

  const finalDays = daysText(stats.maxDays, stats.hasPlan, stats.isCashOnly);
  if (animate && !reducedMotion() && stats.hasPlan && stats.maxDays > 0) {
    const target = Math.min(stats.maxDays, 90);
    countUp(daysNode, 0, target, 820, (v) => {
      const r = Math.max(1, Math.round(v));
      if (stats.maxDays > 90 && r >= 90) return '90+ days';
      return r === 1 ? '1 day' : r + ' days';
    }, 0, runId);
  } else {
    setNum(daysNode, finalDays);
  }

  if (animate && !reducedMotion()) {
    countUp(keepNode, 0, stats.keep, 900, usd, 120, runId);
  } else {
    setNum(keepNode, usd(stats.keep));
  }

  extraNode.textContent = '+' + usd(stats.extra) + ' vs selling today';
  extraNode.classList.toggle('positive', stats.extra >= 0.5);
  if (stats.stuck >= 1) extraNode.append(el('span', 'chunks-stuck', usd(stats.stuck) + ' stuck'));

  buildChunkBars(barsNode, stats, !animate);
  if (animate) triggerChunkBars(barsNode);
}

function hasCoinDetail(h, t) {
  const hasPnl = !!(h.pnl && h.pnl.costUsd > 0);
  const hasProof = !!(t && t.proof && t.proof.status === 'ok' && (h.network || 'solana') === 'solana');
  return hasPnl || hasProof;
}

function renderCoinsDesktop() {
  const list = $('coins-list');
  list.replaceChildren();
  const rows = sortedHoldings();

  for (const h of rows) {
    const t = tokenFor(h);
    const key = rowKey(h);
    const item = el('div', 'coin-item');
    const expandable = hasCoinDetail(h, t);
    const isOpen = expandable && state.expanded.has(key);

    const rowTag = expandable ? 'button' : 'div';
    const row = el(rowTag, 'coin-row' + (expandable ? ' expandable' : ''));
    if (expandable) {
      row.type = 'button';
      row.setAttribute('aria-expanded', String(isOpen));
    }

    // Coin cell
    const idCell = el('span', 'coin-id');
    idCell.append(makeLogo(h), el('span', 'coin-sym', h.symbol || h.name || 'Unknown'));
    const chain = chainLabel(h);
    if (chain) idCell.append(el('span', 'chain-tag', chain));
    row.append(idCell);

    // Wallet shows
    const shownVal = t && t.ok ? t.shown : h.shown;
    row.append(el('span', 'cell-num', usd(shownVal)));

    // Really worth / You lose / Days
    if (h.kind === 'cash') {
      row.append(
        el('span', 'cell-num', usd(h.shown)),
        el('span', 'cell-num muted', '0%'),
        el('span', 'cell-num muted', '–')
      );
    } else if (!t && h.check) {
      const pendingCell = el('span', 'cell-num');
      pendingCell.append(el('span', 'skel'));
      row.append(pendingCell, el('span', 'cell-num muted', '–'), el('span', 'cell-num muted', '–'));
    } else if (t && t.ok) {
      const hasLoss = t.haircutPct >= 0.05;
      row.append(
        el('span', 'cell-num', usd(t.real)),
        el('span', 'cell-num' + (hasLoss ? ' loss' : ' muted'), lossPctFmt(t.haircutPct)),
        el('span', 'cell-num' + (coinDaysCell(h, t) === '–' ? ' muted' : ''), coinDaysCell(h, t))
      );
    } else {
      row.append(
        el('span', 'cell-nodata', 'No data'),
        el('span', 'cell-num muted', '–'),
        el('span', 'cell-num muted', '–')
      );
    }

    row.append(el('span', 'coin-toggle', expandable ? (isOpen ? '−' : '+') : ''));

    item.append(row);

    // Retry bar for failed live coin check (sibling, never nested in button)
    if (t && t.__error) {
      const rbar = el('div', 'coin-retry-bar');
      const rbtn = el('button', 'btn-ghost', 'Try again');
      rbtn.type = 'button';
      rbtn.addEventListener('click', () => {
        state.rows.delete(rowKey(h));
        state.rows.delete(h.mint);
        renderAll(false);
        checkOne(h, state.run);
      });
      rbar.append(rbtn);
      item.append(rbar);
    }

    // Expandable detail drawer
    if (expandable) {
      const detail = el('div', 'coin-detail');
      detail.hidden = !isOpen;

      if (h.pnl && h.pnl.costUsd > 0) {
        const paidPair = el('div', 'detail-pair');
        paidPair.append(el('span', 'detail-k', 'Paid'), el('span', 'detail-v strong', usd(h.pnl.costUsd)));
        detail.append(paidPair);

        const realVal = h.kind === 'cash' ? h.shown : (t && t.ok ? t.real : null);
        if (realVal != null) {
          const vsPair = el('div', 'detail-pair');
          const cls = realVal >= h.pnl.costUsd ? 'detail-v strong mint' : 'detail-v strong loss';
          vsPair.append(el('span', 'detail-k', 'Really worth'), el('span', cls, usd(realVal)));
          detail.append(vsPair);
        }
      }

      if (t && t.proof && t.proof.status === 'ok' && (h.network || 'solana') === 'solana') {
        const jupPair = el('div', 'detail-pair');
        jupPair.append(el('span', 'detail-k', 'Checked with Jupiter'), el('span', 'detail-v', usd(t.proof.jupiterUsd)));
        detail.append(jupPair);
      }

      row.addEventListener('click', () => {
        const open = !detail.hidden;
        detail.hidden = open;
        row.setAttribute('aria-expanded', String(!open));
        const tog = row.querySelector('.coin-toggle');
        if (tog) tog.textContent = open ? '+' : '−';
        if (open) state.expanded.delete(key);
        else state.expanded.add(key);
        if (!open) fitAll();
      });

      item.append(detail);
    }

    list.append(item);
  }
}

// ---- Mobile Swipe Deck Rendering ----
function makeMobilePaceSwitch() {
  const seg = el('div', 'seg m-seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Selling pace');
  const opts = [
    { pct: 20, label: 'Faster' },
    { pct: 10, label: 'Balanced' },
    { pct: 5, label: 'Safest' }
  ];
  for (const o of opts) {
    const b = el('button', null, o.label);
    b.type = 'button';
    b.dataset.pct = String(o.pct);
    b.setAttribute('aria-pressed', String(state.pct === o.pct));
    b.addEventListener('click', () => setPace(o.pct));
    seg.append(b);
  }
  return seg;
}

function makeMobileSortSwitch() {
  const seg = el('div', 'seg m-sort');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Sort coins');
  const opts = [
    { sort: 'value', label: 'Biggest' },
    { sort: 'trapped', label: 'Biggest loss' }
  ];
  for (const o of opts) {
    const b = el('button', null, o.label);
    b.type = 'button';
    b.dataset.sort = o.sort;
    b.setAttribute('aria-pressed', String(state.sort === o.sort));
    b.addEventListener('click', () => setSort(o.sort));
    seg.append(b);
  }
  return seg;
}

function scrollToCard(index) {
  const deck = $('deck');
  const cards = deck.querySelectorAll('.deck-card');
  const target = cards[index];
  if (!target) return;
  deck.scrollTo({
    left: Math.max(0, target.offsetLeft - 16),
    behavior: reducedMotion() ? 'auto' : 'smooth'
  });
}

function updateActiveDot(index) {
  state.activeCard = index;
  const dots = $('deck-dots').querySelectorAll('.deck-dot');
  dots.forEach((d, i) => d.setAttribute('aria-selected', String(i === index)));
}

function animateMobileCard(cardEl, stats, runId) {
  const kind = cardEl.dataset.cardKind;
  if (kind === 'summary') {
    const sNode = cardEl.querySelector('[data-m="shown"]');
    const rNode = cardEl.querySelector('[data-m="real"]');
    const lNode = cardEl.querySelector('[data-m="loss"]');
    const pNode = cardEl.querySelector('[data-m="pct"]');
    const bar = cardEl.querySelector('.worth-bar');
    const keepEl = cardEl.querySelector('.worth-keep');
    const lossEl = cardEl.querySelector('.worth-loss');
    countUp(sNode, 0, stats.shown, 760, usd, 0, runId);
    countUp(rNode, 0, stats.real, 900, usd, 180, runId);
    countUp(lNode, 0, stats.loss, 820, lossUsd, 360, runId);
    countUp(pNode, 0, stats.lossPct, 820, lossPctFmt, 360, runId);
    setWorthBar(bar, keepEl, lossEl, stats, true, runId);
  } else if (kind === 'chunks') {
    const dNode = cardEl.querySelector('[data-m="days"]');
    const kNode = cardEl.querySelector('[data-m="keep"]');
    const bars = cardEl.querySelector('.chunk-bars');
    if (stats.hasPlan && stats.maxDays > 0) {
      const target = Math.min(stats.maxDays, 90);
      countUp(dNode, 0, target, 820, (v) => {
        const r = Math.max(1, Math.round(v));
        if (stats.maxDays > 90 && r >= 90) return '90+ days';
        return r === 1 ? '1 day' : r + ' days';
      }, 0, runId);
    }
    countUp(kNode, 0, stats.keep, 900, usd, 120, runId);
    triggerChunkBars(bars);
  } else if (kind === 'coin') {
    const shown = Number(cardEl.dataset.shown);
    const real = cardEl.dataset.real !== '' ? Number(cardEl.dataset.real) : null;
    const loss = cardEl.dataset.loss !== '' ? Number(cardEl.dataset.loss) : null;
    const sNode = cardEl.querySelector('[data-m="c-shown"]');
    const rNode = cardEl.querySelector('[data-m="c-real"]');
    const lNode = cardEl.querySelector('[data-m="c-loss"]');
    if (sNode && Number.isFinite(shown)) countUp(sNode, 0, shown, 720, usd, 0, runId);
    if (rNode && real != null && Number.isFinite(real)) countUp(rNode, 0, real, 860, usd, 140, runId);
    if (lNode && loss != null && Number.isFinite(loss)) countUp(lNode, 0, loss, 760, lossPctFmt, 260, runId);
  }
}

function renderMobileDeck(stats, fresh) {
  const deck = $('deck');
  const dots = $('deck-dots');
  const prevScroll = fresh ? 0 : deck.scrollLeft;
  deck.replaceChildren();
  dots.replaceChildren();

  const top5 = sortedHoldings().slice(0, 5);
  const cards = [];

  // Card 1: Three numbers + bar
  const c1 = el('article', 'deck-card');
  c1.dataset.cardIndex = '0';
  c1.dataset.cardKind = 'summary';

  const c1Meta = el('div', 'card-meta');
  if (state.recordedAt) {
    c1Meta.append(el('span', 'pill', savedLabel(state.recordedAt)));
    const rbtn = el('button', 'btn-ghost', 'Refresh');
    rbtn.type = 'button';
    rbtn.dataset.refresh = '1';
    rbtn.addEventListener('click', () => triggerRefresh(rbtn));
    c1Meta.append(rbtn);
  } else {
    const a = el('span', 'meta-addr', shortAddr(state.address));
    a.title = state.address;
    c1Meta.append(a);
    if (!stats.allSettled && stats.want > 0) {
      c1Meta.append(el('span', 'meta-status', stats.settled + ' / ' + stats.want));
    }
  }
  c1.append(c1Meta);

  const stack = el('div', 'm-stack');
  const g1 = el('div');
  g1.append(el('div', 'm-stat-label', 'Wallet shows'));
  const mShown = el('div', 'm-stat-val', usd(stats.shown));
  mShown.dataset.m = 'shown';
  g1.append(mShown);

  const g2 = el('div');
  g2.append(el('div', 'm-stat-label', 'Really worth'));
  const mReal = el('div', 'm-stat-val huge', usd(stats.real));
  mReal.dataset.m = 'real';
  g2.append(mReal);

  const g3 = el('div');
  g3.append(el('div', 'm-stat-label', 'You lose'));
  const lossRow = el('div', 'm-loss-row');
  const mLoss = el('span', 'm-stat-val ' + (stats.hasLoss ? 'loss' : 'muted'), lossUsd(stats.loss));
  mLoss.dataset.m = 'loss';
  const mPct = el('span', 'm-loss-pct' + (stats.hasLoss ? '' : ' muted'), lossPctFmt(stats.lossPct));
  mPct.dataset.m = 'pct';
  lossRow.append(mLoss, mPct);
  g3.append(lossRow);

  stack.append(g1, g2, g3);
  c1.append(stack);

  const mBar = el('div', 'worth-bar');
  mBar.setAttribute('role', 'img');
  mBar.setAttribute('aria-label', 'Really worth versus loss');
  const mKeep = el('div', 'worth-keep');
  const mLossBar = el('div', 'worth-loss');
  mBar.append(mKeep, mLossBar);
  c1.append(mBar);
  const c1Done = state.revealedCards.has(0) || reducedMotion();
  setWorthBar(mBar, mKeep, mLossBar, stats, false, state.run);
  if (!c1Done) {
    mKeep.style.setProperty('--keep-w', '0%');
    mLossBar.style.setProperty('--loss-w', '0%');
  }
  cards.push({ el: c1, label: 'Wallet worth' });

  // Card 2: Sell in chunks
  const c2 = el('article', 'deck-card');
  c2.dataset.cardIndex = '1';
  c2.dataset.cardKind = 'chunks';

  const c2Head = el('div', 'm-card-head');
  c2Head.append(el('h2', 'm-card-title', 'Sell in chunks'));
  c2.append(c2Head, makeMobilePaceSwitch());

  const mDays = el('div', 'm-chunks-days', daysText(stats.maxDays, stats.hasPlan, stats.isCashOnly));
  mDays.dataset.m = 'days';
  const mKeepWrap = el('div', 'm-chunks-keep');
  mKeepWrap.append(el('span', 'keep-prefix', 'keep'));
  const mKeepVal = el('span', 'keep-val', usd(stats.keep));
  mKeepVal.dataset.m = 'keep';
  mKeepWrap.append(mKeepVal);
  const mExtra = el('div', 'm-chunks-extra' + (stats.extra >= 0.5 ? ' positive' : ''), '+' + usd(stats.extra) + ' vs selling today');
  if (stats.stuck >= 1) mExtra.append(el('span', 'chunks-stuck', usd(stats.stuck) + ' stuck'));
  const mChunkBars = el('div', 'chunk-bars');
  mChunkBars.setAttribute('aria-hidden', 'true');
  const c2Done = state.revealedCards.has(1) || reducedMotion();
  buildChunkBars(mChunkBars, stats, c2Done);
  c2.append(mDays, mKeepWrap, mExtra, mChunkBars);
  cards.push({ el: c2, label: 'Sell in chunks' });

  // Card 3: Top coins (max 5 compact rows)
  const c3 = el('article', 'deck-card');
  c3.dataset.cardIndex = '2';
  c3.dataset.cardKind = 'top';

  const c3Head = el('div', 'm-card-head');
  c3Head.append(el('h2', 'm-card-title', 'Top coins'), makeMobileSortSwitch());
  c3.append(c3Head);

  const topList = el('div', 'm-top-list');
  top5.forEach((h, idx) => {
    const t = tokenFor(h);
    const r = el('button', 'm-top-row');
    r.type = 'button';
    const id = el('span', 'coin-id');
    id.append(makeLogo(h), el('span', 'coin-sym', h.symbol || h.name || 'Unknown'));
    const ch = chainLabel(h);
    if (ch) id.append(el('span', 'chain-tag', ch));
    r.append(id);

    if (h.kind === 'cash') {
      r.append(el('span', 'm-top-real', usd(h.shown)), el('span', 'm-top-loss muted', '0%'));
    } else if (!t && h.check) {
      const sk = el('span', 'm-top-real');
      sk.append(el('span', 'skel'));
      r.append(sk, el('span', 'm-top-loss muted', '–'));
    } else if (t && t.ok) {
      const hasLoss = t.haircutPct >= 0.05;
      r.append(
        el('span', 'm-top-real', usd(t.real)),
        el('span', 'm-top-loss' + (hasLoss ? '' : ' muted'), lossPctFmt(t.haircutPct))
      );
    } else {
      r.append(el('span', 'm-top-real muted', 'No data'), el('span', 'm-top-loss muted', '–'));
    }

    r.addEventListener('click', () => scrollToCard(3 + idx));
    topList.append(r);
  });
  c3.append(topList);
  cards.push({ el: c3, label: 'Top coins' });

  // Cards 4..N: One card per top-5 coin
  top5.forEach((h, idx) => {
    const t = tokenFor(h);
    const cardIdx = 3 + idx;
    const cc = el('article', 'deck-card');
    cc.dataset.cardIndex = String(cardIdx);
    cc.dataset.cardKind = 'coin';

    const shownVal = t && t.ok ? t.shown : h.shown;
    const realVal = h.kind === 'cash' ? h.shown : (t && t.ok ? t.real : null);
    const lossVal = h.kind === 'cash' ? 0 : (t && t.ok ? t.haircutPct : null);
    cc.dataset.shown = String(shownVal);
    cc.dataset.real = realVal != null ? String(realVal) : '';
    cc.dataset.loss = lossVal != null ? String(lossVal) : '';

    const head = el('div', 'm-coin-head');
    head.append(makeLogo(h), el('span', 'm-coin-name', h.symbol || h.name || 'Unknown'));
    const ch = chainLabel(h);
    if (ch) head.append(el('span', 'chain-tag', ch));
    cc.append(head);

    const grid = el('div', 'm-coin-grid');

    const cell = (label, valText, valCls, dataKey, wide) => {
      const box = el('div', wide ? 'm-wide' : null);
      box.append(el('div', 'm-stat-label', label));
      const v = el('div', 'm-coin-cell-val' + (valCls ? ' ' + valCls : ''), valText);
      if (dataKey) v.dataset.m = dataKey;
      box.append(v);
      return box;
    };

    grid.append(cell('Wallet shows', usd(shownVal), '', 'c-shown', true));
    if (realVal != null) {
      grid.append(cell('Really worth', usd(realVal), 'big', 'c-real', true));
    } else if (!t && h.check) {
      const box = el('div', 'm-wide');
      box.append(el('div', 'm-stat-label', 'Really worth'));
      const v = el('div', 'm-coin-cell-val');
      v.append(el('span', 'skel'));
      box.append(v);
      grid.append(box);
    } else {
      grid.append(cell('Really worth', 'No data', 'muted', '', true));
    }

    if (lossVal != null) {
      grid.append(cell('You lose', lossPctFmt(lossVal), lossVal >= 0.05 ? 'loss' : 'muted', 'c-loss'));
    } else {
      grid.append(cell('You lose', '–', 'muted', ''));
    }

    grid.append(cell('Days', coinDaysFull(h, t), coinDaysFull(h, t) === '–' ? 'muted' : '', ''));
    cc.append(grid);

    const hasPnl = !!(h.pnl && h.pnl.costUsd > 0);
    const hasJup = !!(t && t.proof && t.proof.status === 'ok' && (h.network || 'solana') === 'solana');
    if (hasPnl || hasJup) {
      const foot = el('div', 'm-coin-foot');
      if (hasPnl) {
        const pRow = el('div', 'm-coin-extra');
        pRow.append(el('span', 'k', 'Paid'), el('span', 'v', usd(h.pnl.costUsd)));
        foot.append(pRow);
      }
      if (hasJup) {
        const jRow = el('div', 'm-coin-extra');
        jRow.append(el('span', 'k', 'Checked with Jupiter'), el('span', 'v', usd(t.proof.jupiterUsd)));
        foot.append(jRow);
      }
      cc.append(foot);
    }

    cards.push({ el: cc, label: h.symbol || h.name || 'Coin' });
  });

  cards.forEach((c, i) => {
    deck.append(c.el);
    const dot = el('button', 'deck-dot');
    dot.type = 'button';
    dot.setAttribute('role', 'tab');
    dot.setAttribute('aria-label', c.label);
    dot.setAttribute('aria-selected', String(i === (fresh ? 0 : state.activeCard)));
    dot.addEventListener('click', () => scrollToCard(i));
    dots.append(dot);
  });

  if (fresh) {
    deck.scrollLeft = 0;
    state.activeCard = 0;
  } else {
    deck.scrollLeft = prevScroll;
  }
}

// ---- Observers ----
function setupObservers(stats) {
  clearObservers();
  const runId = state.run;

  // Desktop scroll reveal (>= 40% in view, capped for tall blocks)
  const blocks = [
    { el: $('block-summary'), key: 'summary' },
    { el: $('block-chunks'), key: 'chunks' },
    { el: $('block-coins'), key: 'coins' }
  ];

  for (const b of blocks) {
    if (state.revealedDesktop.has(b.key) || reducedMotion()) {
      b.el.classList.remove('will-reveal');
      b.el.classList.add('revealed');
      state.revealedDesktop.add(b.key);
      continue;
    }
    b.el.classList.add('will-reveal');
    b.el.classList.remove('revealed');
  }

  if (!isMobile() && !reducedMotion() && 'IntersectionObserver' in window) {
    for (const b of blocks) {
      if (state.revealedDesktop.has(b.key)) continue;
      const h = b.el.offsetHeight || 200;
      const thresh = Math.max(0.05, Math.min(0.4, (window.innerHeight * 0.4) / h));
      const ob = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          ob.disconnect();
          if (runId !== state.run || state.revealedDesktop.has(b.key)) return;
          state.revealedDesktop.add(b.key);
          b.el.classList.remove('will-reveal');
          b.el.classList.add('revealed');
          const curStats = computeStats();
          if (b.key === 'summary') applySummaryDesktop(curStats, true, runId);
          else if (b.key === 'chunks') applyChunksDesktop(curStats, true, runId);
        }
      }, { threshold: thresh });
      ob.observe(b.el);
      state.observers.push(ob);
    }
  } else if (!isMobile()) {
    applySummaryDesktop(stats, false, runId);
    applyChunksDesktop(stats, false, runId);
  }

  // Mobile deck card observer (>= 60% visible in deck)
  const deck = $('deck');
  if (isMobile() && deck && 'IntersectionObserver' in window) {
    const ob = new IntersectionObserver((entries) => {
      if (runId !== state.run) return;
      for (const entry of entries) {
        if (!entry.isIntersecting || entry.intersectionRatio < 0.6) continue;
        const idx = Number(entry.target.dataset.cardIndex);
        updateActiveDot(idx);
        if (!state.revealedCards.has(idx)) {
          state.revealedCards.add(idx);
          if (!reducedMotion()) animateMobileCard(entry.target, computeStats(), runId);
        }
      }
    }, { root: deck, threshold: [0.6] });
    for (const card of deck.querySelectorAll('.deck-card')) ob.observe(card);
    state.observers.push(ob);
  }
}

// ---- Master Render ----
function renderAll(fresh) {
  if (!state.wallet) return;
  const stats = computeStats();
  renderMetaBar(stats);

  const summaryRevealed = state.revealedDesktop.has('summary') || reducedMotion();
  const chunksRevealed = state.revealedDesktop.has('chunks') || reducedMotion();

  if (summaryRevealed) {
    applySummaryDesktop(stats, false, state.run);
  } else if (fresh) {
    $('worth-keep').style.setProperty('--keep-w', '0%');
    $('worth-loss').style.setProperty('--loss-w', '0%');
  }
  if (chunksRevealed) {
    applyChunksDesktop(stats, false, state.run);
  } else if (fresh) {
    buildChunkBars($('chunk-bars'), stats, false);
  }
  renderCoinsDesktop();
  renderMobileDeck(stats, fresh);
  fitAll();

  if (fresh) {
    setupObservers(stats);
  } else if (isMobile()) {
    // Re-attach deck observer after DOM rebuild without resetting revealedCards
    setupObservers(stats);
  }
}

// ---- Controls ----
function syncControls() {
  for (const b of document.querySelectorAll('[data-pct]')) {
    b.setAttribute('aria-pressed', String(+b.dataset.pct === state.pct));
  }
  for (const b of document.querySelectorAll('[data-sort]')) {
    b.setAttribute('aria-pressed', String(b.dataset.sort === state.sort));
  }
  for (const b of $('samples').querySelectorAll('button')) {
    b.setAttribute('aria-current', b.dataset.sampleId && b.dataset.sampleId === state.sampleId ? 'true' : 'false');
  }
}

function setPace(pct) {
  if (state.pct === pct) return;
  state.pct = pct;
  syncControls();
  if (!state.wallet) return;
  const stats = computeStats();
  applyChunksDesktop(stats, true, state.run);
  renderCoinsDesktop();
  renderMobileDeck(stats, false);
  if (isMobile()) {
    const c2 = $('deck').querySelector('[data-card-kind="chunks"]');
    if (c2) {
      buildChunkBars(c2.querySelector('.chunk-bars'), stats, false);
      triggerChunkBars(c2.querySelector('.chunk-bars'));
    }
    setupObservers(stats);
  }
}

function setSort(sort) {
  if (state.sort === sort) return;
  state.sort = sort;
  syncControls();
  if (!state.wallet) return;
  const stats = computeStats();
  renderCoinsDesktop();
  renderMobileDeck(stats, false);
  if (isMobile()) setupObservers(stats);
}

// ---- Errors ----
function showError(msg, retryFn) {
  const row = $('err-row');
  const txt = $('err');
  const btn = $('err-retry');
  if (!msg) {
    row.hidden = true;
    txt.textContent = '';
    btn.hidden = true;
    btn.onclick = null;
    return;
  }
  txt.textContent = msg;
  if (retryFn) {
    btn.hidden = false;
    btn.onclick = retryFn;
  } else {
    btn.hidden = true;
    btn.onclick = null;
  }
  row.hidden = false;
}

// The server decides what is a valid address and says why; the page shows that text as it is.
function mapError(err) {
  if (!err) return { msg: 'Could not reach the server. Try again.', retry: true };
  if (err.code === 'EMPTY') return { msg: 'No coins found', retry: false };
  const said = typeof err.serverMessage === 'string' ? err.serverMessage.trim() : '';
  if (err.status >= 400 && err.status < 500 && err.status !== 429) return { msg: said || 'Not a wallet address', retry: false };
  if (err.status) return { msg: said || 'CoinGecko is busy', retry: true };
  return { msg: 'Could not reach the server. Try again.', retry: true };
}

// ---- Data Loading ----
async function api(url) {
  const res = await fetch(url);
  let body = {};
  try { body = await res.json(); } catch (e) { /* non-JSON */ }
  if (!res.ok) {
    const e = new Error(typeof body.error === 'string' && body.error ? body.error : 'CoinGecko is busy');
    e.status = res.status;
    e.serverMessage = typeof body.error === 'string' ? body.error : '';
    throw e;
  }
  return body;
}

async function checkOne(h, run) {
  const net = h.network || 'solana';
  const url = '/api/token?mint=' + encodeURIComponent(h.mint) +
    '&raw=' + encodeURIComponent(h.raw) +
    '&decimals=' + encodeURIComponent(h.decimals) +
    '&network=' + encodeURIComponent(net);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const t = await api(url);
      if (run !== state.run) return;
      state.rows.set(rowKey(h), t);
      return renderAll(false);
    } catch (e) {
      if (run !== state.run) return;
      if (attempt < 2 && (e.status === 429 || e.status === 502 || e.status === 503 || !e.status)) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      state.rows.set(rowKey(h), { __error: 'CoinGecko is busy' });
      return renderAll(false);
    }
  }
}

function present(w, address, recordedAt, sampleId) {
  state.wallet = w;
  state.address = address;
  state.recordedAt = recordedAt || null;
  state.sampleId = sampleId || null;
  state.expanded = new Set();
  state.revealedDesktop = new Set();
  state.revealedCards = new Set();
  for (const n of document.querySelectorAll('[data-fit]')) delete n.dataset.fit;

  $('result').hidden = false;
  syncControls();
  renderAll(true);
  document.title = shortAddr(address) + ' · Real Worth by Wispy';

  if (isMobile()) {
    requestAnimationFrame(() => {
      $('mobile-view').scrollIntoView({
        behavior: reducedMotion() ? 'auto' : 'smooth',
        block: 'start'
      });
    });
  }
}

function triggerRefresh(btn) {
  if (!state.address) return;
  for (const b of document.querySelectorAll('#refresh-btn, [data-refresh]')) {
    b.disabled = true;
    b.textContent = 'Refreshing...';
  }
  loadWallet(state.address, true);
}

async function loadSample(s, push = true) {
  showError('');
  let rec = null;
  try { rec = await api('/samples/' + s.address + '.json'); } catch (e) { /* fall back to live */ }
  if (!rec || !rec.wallet) return loadWallet(s.address, push);
  state.run++;
  state.rows = new Map(Object.entries(rec.tokens || {}));
  $('addr').value = s.address;
  present(rec.wallet, s.address, rec.recordedAt, s.id);
  if (push) history.pushState({ sample: s.id }, '', '?sample=' + encodeURIComponent(s.id));
}

async function loadWallet(address, push = true) {
  address = address.trim();
  showError('');
  if (!address) {
    showError('Paste a wallet address');
    return;
  }
  $('addr').value = address;
  $('btn').disabled = true;
  $('btn').textContent = 'Checking...';
  const run = ++state.run;

  try {
    const w = await api('/api/wallet?address=' + encodeURIComponent(address));
    if (run !== state.run) return;
    if (w.empty || !w.holdings || !w.holdings.length) {
      const err = new Error('No coins found');
      err.code = 'EMPTY';
      throw err;
    }
    state.rows = new Map();
    present(w, address, null, null);
    if (push) history.pushState({ address }, '', '?wallet=' + encodeURIComponent(address));

    const queue = w.holdings.filter((h) => h.check);
    let i = 0;
    await Promise.all([0, 1].map(async () => {
      while (i < queue.length) {
        const h = queue[i++];
        await checkOne(h, run);
      }
    }));
  } catch (e) {
    if (run !== state.run) return;
    const mapped = mapError(e);
    showError(mapped.msg, mapped.retry ? () => loadWallet(address, push) : null);
    if (!state.wallet) $('result').hidden = true;
    for (const b of document.querySelectorAll('#refresh-btn, [data-refresh]')) {
      b.disabled = false;
      b.textContent = 'Refresh';
    }
  } finally {
    if (run === state.run) {
      $('btn').disabled = false;
      $('btn').textContent = 'Check';
    }
  }
}

// ---- Events & Init ----
for (const b of document.querySelectorAll('#desktop-view [data-pct]')) {
  b.addEventListener('click', () => setPace(+b.dataset.pct));
}
for (const b of document.querySelectorAll('#desktop-view [data-sort]')) {
  b.addEventListener('click', () => setSort(b.dataset.sort));
}
$('refresh-btn').addEventListener('click', () => triggerRefresh($('refresh-btn')));

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  loadWallet($('addr').value);
});

let lastMobile = isMobile();
window.addEventListener('resize', () => {
  queueFit();
  const nowMobile = isMobile();
  if (nowMobile !== lastMobile) {
    lastMobile = nowMobile;
    if (state.wallet) setupObservers(computeStats());
  }
});

function fromUrl() {
  const q = new URLSearchParams(location.search);
  const a = q.get('wallet');
  const id = q.get('sample');
  const s = id && SAMPLES.find((x) => x.id === id);
  if (a) loadWallet(a, false);
  else if (s) loadSample(s, false);
  else {
    state.run++;
    state.wallet = null;
    state.sampleId = null;
    $('result').hidden = true;
    document.title = 'Real Worth by Wispy';
    syncControls();
  }
}

window.addEventListener('popstate', fromUrl);

(async () => {
  try { SAMPLES = await api('/samples/index.json'); } catch (e) { SAMPLES = []; }
  for (const s of SAMPLES) {
    const b = el('button', null, s.label);
    b.type = 'button';
    b.dataset.sampleId = s.id;
    b.addEventListener('click', () => loadSample(s));
    $('samples').append(b);
  }
  if (location.search) fromUrl();
})();
