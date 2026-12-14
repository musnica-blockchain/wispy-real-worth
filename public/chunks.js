'use strict';
// "Sell in chunks": two controls (max loss, speed) drive one result from the per-coin plan rates.
// plan keys = percent of daily volume sold per day. Lower rate = slower = loses less. Plain script, shares globals with app.js.
// plan keys = percent of the daily trading volume sold per day (the server decides which: 0.5 ... 100). Slower = loses less.
const cp = { mode: 'rate', rate: '10', limit: null, limitLabel: '', idx: 0, panels: [], sel: null };
const cpKeys = (plan) => Object.keys(plan || {}).filter((k) => plan[k]).sort((x, y) => +x - +y);

function cpReset() {
  cp.mode = 'rate';
  cp.rate = '10';
  cp.limit = null;
  cp.limitLabel = '';
  cp.idx = 0;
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
  const keys = [...new Set(toks.flatMap((t) => cpKeys(t.plan)))].sort((x, y) => +x - +y);
  const nowOpt = { rate: null, days: 0, loss: now.loss, shown: now.shown, stuck: 0, coins: [], hasPlan: true };
  // fastest first; keep only options that are really slower AND really cheaper than the one before (otherwise the slider would have dead notches)
  const all = keys.map(cpAgg).filter((o) => o.hasPlan).reverse();
  const opts = [];
  let prev = nowOpt;
  for (const o of all) {
    if (o.days > prev.days && o.loss < prev.loss - Math.max(0.005, prev.loss * 0.0005)) { opts.push(o); prev = o; }
    else if (o.days === prev.days && o.loss < prev.loss - 0.005 && opts.length) { opts[opts.length - 1] = o; prev = o; }
  }
  return { empty: false, now: nowOpt, opts, list: [nowOpt, ...opts], stats: now };
}

// Which option is shown: either the one picked on the speed slider, or the fastest one that stays inside the accepted loss.
function cpPick(m) {
  const list = m.list;
  const least = list[list.length - 1];
  let sel; let note = '';
  if (cp.mode === 'limit' && cp.limit != null) {
    sel = list.find((o) => o.loss <= cp.limit + 1e-9);
    if (!sel) { sel = least; note = 'Not possible: the least you lose is ' + usd(least.loss); }
  } else if (cp.mode === 'idx') {
    sel = list[Math.max(0, Math.min(list.length - 1, cp.idx))];
  } else {
    sel = list.find((o) => o.rate === cp.rate) || list[Math.floor(list.length / 2)];
  }
  return { sel, least, note, index: list.indexOf(sel) };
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
  // 1) the most you accept losing (money)
  const a = ctl('I accept losing at most');
  refs.maxVal = a.val;
  refs.maxRange = el('input', 'cp-range');
  Object.assign(refs.maxRange, { type: 'range', min: '0', max: '1000', step: '1', value: '1000' });
  refs.maxRange.setAttribute('aria-label', 'Most I accept losing');
  refs.maxRange.addEventListener('input', () => {
    const m = cpModel();
    if (!m || m.empty) return;
    const least = m.list[m.list.length - 1].loss;
    const top = m.now.loss;
    cp.mode = 'limit';
    cp.limit = least + ((top - least) * (+refs.maxRange.value)) / 1000;
    cp.limitLabel = '';
    cpUpdate(refs.maxRange);
  });
  refs.chips = el('div', 'cp-chips');
  const picks = [['$100', { usd: 100 }], ['1%', { pct: 1 }], ['5%', { pct: 5 }], ['10%', { pct: 10 }], ['25%', { pct: 25 }], ['Any', {}]];
  for (const [label, v] of picks) {
    const b = el('button', 'cp-chip', label);
    b.type = 'button';
    b.dataset.label = label;
    b.addEventListener('click', () => {
      const m = cpModel();
      if (!m || m.empty) return;
      cp.mode = 'limit';
      cp.limit = v.usd != null ? v.usd : v.pct != null ? (v.pct / 100) * m.stats.shown : Infinity;
      cp.limitLabel = label;
      cpUpdate();
    });
    refs.chips.append(b);
  }
  a.c.append(refs.maxRange, refs.chips);

  // 2) how fast (one notch = one real option of the plan)
  const b = ctl('Sell within');
  refs.daysVal = b.val;
  refs.daysRange = el('input', 'cp-range');
  Object.assign(refs.daysRange, { type: 'range', min: '0', max: '1', step: '1', value: '0' });
  refs.daysRange.setAttribute('aria-label', 'How fast to sell');
  refs.daysRange.addEventListener('input', () => {
    cp.mode = 'idx';
    cp.idx = +refs.daysRange.value;
    cp.limitLabel = '';
    cpUpdate(refs.daysRange);
  });
  b.c.append(refs.daysRange);

  const out = el('div', 'cp-out');
  const cell = (cls, lab) => {
    const c = el('div', 'cp-cell');
    const n = el('div', 'cp-big ' + cls, '–');
    const l = el('div', 'cp-cell-lab', lab);
    c.append(n, l);
    out.append(c);
    return { n, l };
  };
  const c1 = cell('cp-days', 'Days to sell');
  const c2 = cell('cp-lose', 'You lose');
  const c3 = cell('cp-keep', 'You keep');
  refs.days = c1.n; refs.lose = c2.n; refs.loseLab = c2.l; refs.keep = c3.n; refs.keepLab = c3.l;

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

function cpFill(p, m, pick, dragging) {
  const r = p.refs;
  const sel = pick.sel;
  const shown = m.stats.shown;
  const least = pick.least.loss;
  const top = m.now.loss;
  r.maxRange.disabled = r.daysRange.disabled = false;
  // speed slider: one notch per real option
  r.daysRange.max = String(Math.max(1, m.list.length - 1));
  if (dragging !== r.daysRange) r.daysRange.value = String(pick.index);
  // loss slider spans from the least you can lose to losing the most (selling all now); it keeps your thumb while you drag it
  const span = top - least;
  r.maxRange.disabled = !(span > 0.005);
  if (dragging !== r.maxRange) {
    const v = cp.mode === 'limit' && cp.limit != null ? cp.limit : sel.loss;
    r.maxRange.value = String(span > 0 ? Math.round(1000 * Math.max(0, Math.min(1, (v - least) / span))) : 1000);
  }
  const limitNow = cp.mode === 'limit' && cp.limit != null
    ? (cp.limit === Infinity ? Infinity : cp.limit)
    : (dragging === r.maxRange ? cp.limit : null);
  if (cp.mode === 'limit' && cp.limit === Infinity) r.maxVal.textContent = 'Any';
  else if (limitNow != null) r.maxVal.textContent = usd(Math.max(0, limitNow)) + ' (' + pctFmt(shown > 0 ? (Math.max(0, limitNow) / shown) * 100 : 0) + ')';
  else r.maxVal.textContent = usd(sel.loss) + ' (' + pctFmt(shown > 0 ? (sel.loss / shown) * 100 : 0) + ')';
  r.daysVal.textContent = sel.rate == null ? 'Today' : cpDaysWord(Math.min(90, sel.days));
  for (const c of r.chips.children) c.setAttribute('aria-pressed', String(cp.mode === 'limit' && cp.limitLabel === c.dataset.label));

  const daysTxt = sel.days > 90 ? '90+ days' : cpDaysWord(sel.days);
  setNum(r.days, daysTxt);
  setNum(r.lose, lossUsd(sel.loss));
  setNum(r.keep, usd(sel.shown - sel.loss));
  r.lose.classList.toggle('muted', sel.loss < 0.005);
  r.loseLab.textContent = sel.rate == null ? 'You lose now' : 'You lose in ' + (sel.days > 90 ? '90+ days' : cpDaysWord(sel.days));
  r.keepLab.textContent = sel.rate == null ? 'You keep now' : 'You keep in ' + (sel.days > 90 ? '90+ days' : cpDaysWord(sel.days));

  r.cmp.replaceChildren();
  r.cmp.append(el('span', null, 'Sell all now: lose ' + usd(m.now.loss)));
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
  r.cmp.replaceChildren(m && m.now ? el('span', null, 'Sell all now: lose ' + usd(m.now.loss)) : '');
  r.note.hidden = true;
  r.grid.replaceChildren();
  r.stuck.hidden = true;
}

let cpCoinTimer = 0;
function cpUpdate(dragging) {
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
  cp.idx = pick.index;
  for (const p of cp.panels) cpFill(p, m, pick, dragging);
  if (pick.sel.rate != null && +pick.sel.rate !== state.pct) {
    state.pct = +pick.sel.rate;
    cancelAnimationFrame(cpCoinTimer);
    cpCoinTimer = requestAnimationFrame(() => { if (state.wallet) renderCoinsDesktop(); });
  }
}
