'use strict';
// "Sell in chunks": two controls (max loss, speed) drive one result from the per-coin plan rates.
// plan keys = percent of daily volume sold per day. Lower rate = slower = loses less. Plain script, shares globals with app.js.
const CP_RATES = ['1', '2', '5', '10', '20', '35', '50'];
const cp = { by: 'rate', rate: '10', maxUsd: null, maxLabel: 'Any', days: 10, panels: [], sel: null };

function cpReset() {
  cp.by = 'rate';
  cp.rate = '10';
  cp.maxUsd = null;
  cp.maxLabel = 'Any';
  cp.days = 10;
  cp.panels = cp.panels.filter((p) => p.root.isConnected);
}

// One option = sell the whole wallet at one participation rate (or right now).
function cpAgg(rate) {
  let loss = 0;
  let shown = 0;
  let stuck = 0;
  const coins = [];
  for (const h of state.wallet.holdings) {
    if (h.kind === 'cash') { shown += h.shown; continue; }
    if (!h.check) continue;
    const t = tokenFor(h);
    if (!t || !t.ok) continue;
    shown += t.shown;
    const p = t.plan ? t.plan[rate] : null;
    if (p && p.days > 0 && p.days <= 90) {
      loss += Math.max(0, t.shown - (p.chunkedRealUsd != null ? p.chunkedRealUsd : t.real));
      coins.push({ shown: t.shown, per: p.perDayUsd > 0 ? p.perDayUsd : t.shown / p.days });
    } else {
      loss += Math.max(0, t.shown - t.real); // needs more than 90 days: only a dump now gets it out
      stuck += t.shown;
    }
  }
  const st = computeStats(state.wallet, state.rows, +rate);
  return { rate, days: st.maxDays, loss, shown, stuck, coins, hasPlan: st.hasPlan };
}

function cpModel() {
  if (!state.wallet) return null;
  const now = computeStats(state.wallet, state.rows, 10);
  if (!(now.shown > 0)) return { empty: true, now: null, opts: [], stats: now };
  const toks = [];
  for (const h of state.wallet.holdings) {
    if (h.kind === 'cash' || !h.check) continue;
    const t = tokenFor(h);
    if (t && t.ok && t.plan) toks.push(t);
  }
  const keys = toks.length ? CP_RATES.filter((k) => toks.some((t) => t.plan[k])) : [];
  const nowOpt = { rate: null, days: 0, loss: now.loss, shown: now.shown, stuck: 0, coins: [], hasPlan: true };
  return { empty: false, now: nowOpt, opts: keys.map(cpAgg).filter((o) => o.hasPlan), stats: now };
}

function cpPick(m) {
  const list = [m.now, ...m.opts.slice().reverse()]; // fastest first
  const least = list.reduce((a, b) => (b.loss < a.loss - 1e-9 ? b : a));
  let sel;
  let note = '';
  if (cp.by === 'loss') {
    const max = cp.maxUsd == null ? Infinity : cp.maxUsd;
    sel = list.find((o) => o.loss <= max + 1e-9);
    if (!sel) { sel = least; note = 'Not possible: the least you lose is ' + usd(least.loss); }
  } else if (cp.by === 'days') {
    sel = list.filter((o) => o.days <= cp.days).reduce((a, b) => (b.loss < a.loss - 1e-9 ? b : a));
  } else {
    sel = m.opts.find((o) => o.rate === cp.rate) || m.opts[Math.floor(m.opts.length / 2)] || m.now;
  }
  return { sel, least, note };
}

function cpFills(sel) {
  const n = Math.min(90, sel.days);
  if (n <= 0) return [1];
  const f = [];
  for (let d = 0; d < n; d++) {
    let s = 0;
    for (const c of sel.coins) s += Math.max(0, Math.min(c.per, c.shown - d * c.per));
    f.push(s);
  }
  const ref = f.slice().sort((x, y) => x - y)[Math.floor((f.length - 1) * 0.75)] || Math.max(...f) || 1;
  return f.map((x) => Math.min(1, x / ref));
}

function cpDaysWord(d) { return d <= 0 ? 'Today' : d === 1 ? '1 day' : d + ' days'; }

function cpMake() {
  const root = el('div', 'cp');
  const refs = {};
  const ctl = (title) => {
    const c = el('div', 'cp-ctl');
    const row = el('div', 'cp-row');
    row.append(el('span', 'cp-lab', title));
    const val = el('span', 'cp-val');
    row.append(val);
    c.append(row);
    return { c, val };
  };
  const a = ctl('I accept losing at most');
  refs.maxVal = a.val;
  refs.maxRange = el('input', 'cp-range');
  Object.assign(refs.maxRange, { type: 'range', min: '0', max: '100', step: '0.1', value: '100' });
  refs.maxRange.setAttribute('aria-label', 'Most I accept losing, percent of wallet');
  refs.maxRange.addEventListener('input', () => {
    const v = +refs.maxRange.value;
    cp.by = 'loss';
    const shown = cpModel().stats.shown;
    cp.maxUsd = v >= 100 ? null : (v / 100) * shown;
    cp.maxLabel = v >= 100 ? 'Any' : pctFmt(v);
    cpUpdate();
  });
  refs.chips = el('div', 'cp-chips');
  const picks = [['$100', { usd: 100 }], ['1%', { pct: 1 }], ['5%', { pct: 5 }], ['10%', { pct: 10 }], ['25%', { pct: 25 }], ['Any', {}]];
  for (const [label, v] of picks) {
    const b = el('button', 'cp-chip', label);
    b.type = 'button';
    b.dataset.label = label;
    b.addEventListener('click', () => {
      cp.by = 'loss';
      const shown = cpModel().stats.shown;
      cp.maxUsd = v.usd != null ? v.usd : v.pct != null ? (v.pct / 100) * shown : null;
      cp.maxLabel = label;
      cpUpdate();
    });
    refs.chips.append(b);
  }
  a.c.append(refs.maxRange, refs.chips);

  const b = ctl('Sell within');
  refs.daysVal = b.val;
  refs.daysRange = el('input', 'cp-range');
  Object.assign(refs.daysRange, { type: 'range', min: '0', max: '90', step: '1', value: '10' });
  refs.daysRange.setAttribute('aria-label', 'Days to sell');
  refs.daysRange.addEventListener('input', () => {
    cp.by = 'days';
    cp.days = +refs.daysRange.value;
    cpUpdate();
  });
  b.c.append(refs.daysRange);

  const out = el('div', 'cp-out');
  const cell = (cls, lab) => {
    const c = el('div', 'cp-cell');
    const n = el('div', 'cp-big ' + cls, '–');
    c.append(n, el('div', 'cp-cell-lab', lab));
    out.append(c);
    return n;
  };
  refs.days = cell('cp-days', 'Time');
  refs.lose = cell('cp-lose', 'You lose');
  refs.keep = cell('cp-keep', 'You keep');

  refs.cmp = el('div', 'cp-cmp');
  refs.note = el('div', 'cp-note');
  refs.grid = el('div', 'cp-grid');
  refs.grid.setAttribute('aria-hidden', 'true');
  refs.stuck = el('div', 'cp-stuck');
  root.append(a.c, b.c, out, refs.cmp, refs.note, refs.grid, refs.stuck);
  const panel = { root, refs };
  cp.panels.push(panel);
  return root;
}

function cpFill(p, m, pick) {
  const r = p.refs;
  const sel = pick.sel;
  const shown = m.stats.shown;
  r.maxRange.disabled = r.daysRange.disabled = false;
  // controls follow the result so both always show the same answer
  if (cp.by === 'loss') {
    r.maxVal.textContent = cp.maxLabel === 'Any' ? 'Any' : cp.maxLabel + ' (' + usd(cp.maxUsd) + ')';
  } else {
    r.maxVal.textContent = usd(sel.loss) + ' (' + pctFmt(shown > 0 ? (sel.loss / shown) * 100 : 0) + ')';
  }
  if (document.activeElement !== r.maxRange) r.maxRange.value = String(cp.by === 'loss' ? (cp.maxUsd == null ? 100 : Math.min(100, (cp.maxUsd / shown) * 100)) : Math.min(100, (sel.loss / shown) * 100));
  const dshow = Math.min(90, sel.days);
  r.daysVal.textContent = cpDaysWord(cp.by === 'days' ? cp.days : dshow);
  if (document.activeElement !== r.daysRange) r.daysRange.value = String(cp.by === 'days' ? cp.days : dshow);
  for (const c of r.chips.children) c.setAttribute('aria-pressed', String(cp.by === 'loss' && c.dataset.label === cp.maxLabel));

  const daysTxt = sel.days > 90 ? '90+ days' : cpDaysWord(sel.days);
  setNum(r.days, daysTxt);
  setNum(r.lose, lossUsd(sel.loss));
  setNum(r.keep, usd(sel.shown - sel.loss));
  r.lose.classList.toggle('muted', sel.loss < 0.005);

  r.cmp.replaceChildren();
  r.cmp.append(el('span', null, 'Sell now: lose ' + usd(m.now.loss).replace(/^/, '')));
  if (sel.rate != null) r.cmp.append(el('span', 'cp-cmp-b', 'In ' + cpDaysWord(sel.days).toLowerCase() + ': lose ' + usd(sel.loss)));
  r.note.textContent = pick.note;
  r.note.hidden = !pick.note;

  const fills = cpFills(sel);
  if (r.grid.children.length !== fills.length) {
    r.grid.replaceChildren();
    for (let i = 0; i < fills.length; i++) {
      const d = el('span', 'cp-day');
      d.append(el('span', 'cp-fill'));
      r.grid.append(d);
    }
  }
  fills.forEach((f, i) => r.grid.children[i].firstChild.style.setProperty('--f', (Math.max(0.12, f) * 100).toFixed(0) + '%'));
  r.grid.classList.toggle('one', fills.length === 1);
  r.stuck.textContent = sel.stuck >= 1 ? usd(sel.stuck) + ' stuck' : '';
  r.stuck.hidden = sel.stuck < 1;
}

function cpFillEmpty(p, text, m) {
  const r = p.refs;
  r.maxRange.disabled = r.daysRange.disabled = true;
  r.maxVal.textContent = r.daysVal.textContent = '–';
  setNum(r.days, text);
  setNum(r.lose, m && m.now ? lossUsd(m.now.loss) : '–');
  setNum(r.keep, m && m.now ? usd(m.now.shown - m.now.loss) : '–');
  r.cmp.replaceChildren(m && m.now ? el('span', null, 'Sell now: lose ' + usd(m.now.loss)) : '');
  r.note.hidden = true;
  r.grid.replaceChildren();
  r.stuck.hidden = true;
}

let cpCoinTimer = 0;
function cpUpdate() {
  cp.panels = cp.panels.filter((p) => p.root.isConnected);
  const m = cpModel();
  if (!m) return;
  if (m.empty || !m.opts.length) {
    const text = m.stats.allSettled || m.stats.want === 0 ? 'No data' : '–';
    for (const p of cp.panels) cpFillEmpty(p, text, m);
    return;
  }
  const pick = cpPick(m);
  cp.sel = pick.sel;
  if (cp.by !== 'days') cp.days = Math.min(90, pick.sel.days);
  for (const p of cp.panels) cpFill(p, m, pick);
  if (pick.sel.rate != null && +pick.sel.rate !== state.pct) {
    state.pct = +pick.sel.rate;
    cancelAnimationFrame(cpCoinTimer);
    cpCoinTimer = requestAnimationFrame(() => { if (state.wallet) renderCoinsDesktop(); });
  }
}
