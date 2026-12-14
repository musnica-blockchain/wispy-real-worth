'use strict';
// "Type coins" mode: coin + amount rows (no address needed), result via /api/manual then per-coin /api/token.
const typed = { rows: [], timers: new Map() };
const MAX_ROWS = 25;

function newRow(r) { return Object.assign({ id: '', symbol: '', name: '', thumb: '', amount: '', q: '', sugg: [] }, r || {}); }

function setMode(m) {
  const coins = m === 'coins';
  for (const b of document.querySelectorAll('.mode button')) b.setAttribute('aria-pressed', String(b.dataset.mode === m));
  $('form').hidden = coins;
  $('typed').hidden = !coins;
  $('wmenu').hidden = true;
  showError('');
  if (coins && !typed.rows.length) { typed.rows.push(newRow()); renderTyped(); }
}

function renderTyped() {
  const box = $('typed-rows');
  box.replaceChildren();
  typed.rows.forEach((r, i) => {
    const row = el('div', 'trow');
    const field = el('div', 'tfield');
    const inp = el('input', 'tin');
    inp.type = 'text';
    inp.placeholder = 'Search a coin';
    inp.setAttribute('aria-label', 'Coin');
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    inp.value = r.id ? (r.symbol || r.id) + (r.name && r.name !== r.symbol ? ' · ' + r.name : '') : r.q;
    inp.addEventListener('input', () => {
      r.id = ''; r.q = inp.value; r.thumb = '';
      clearTimeout(typed.timers.get(r));
      if (r.q.trim().length < 2) { r.sugg = []; drawSugg(field, r, inp); return; }
      typed.timers.set(r, setTimeout(async () => {
        try {
          const a = await api('/api/search?q=' + encodeURIComponent(r.q.trim()));
          if (inp.value !== r.q) return;
          r.sugg = (a.coins || []).slice(0, 6);
        } catch (e) { r.sugg = []; }
        drawSugg(field, r, inp);
      }, 250));
    });
    inp.addEventListener('focus', () => { if (!r.id) inp.select(); });
    field.append(inp);
    const amt = el('input', 'tin tamt');
    amt.type = 'text';
    amt.inputMode = 'decimal';
    amt.placeholder = 'Amount';
    amt.setAttribute('aria-label', 'Amount');
    amt.autocomplete = 'off';
    amt.value = r.amount;
    amt.addEventListener('input', () => { r.amount = amt.value; });
    amt.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); checkTyped(); } });
    const rm = el('button', 'trm', '✕');
    rm.type = 'button';
    rm.setAttribute('aria-label', 'Remove coin');
    rm.addEventListener('click', () => { typed.rows.splice(i, 1); if (!typed.rows.length) typed.rows.push(newRow()); renderTyped(); });
    row.append(field, amt, rm);
    box.append(row);
    drawSugg(field, r, inp);
  });
}

function drawSugg(field, r, inp) {
  const old = field.querySelector('.sugg');
  if (old) old.remove();
  if (r.id || !r.sugg.length) return;
  const list = el('div', 'sugg');
  for (const c of r.sugg) {
    const b = el('button', 'sugg-item');
    b.type = 'button';
    b.append(makeLogo({ image: c.thumb, symbol: c.symbol, name: c.name }), el('span', 'sugg-sym', c.symbol), el('span', 'sugg-name', c.name));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      Object.assign(r, { id: c.id, symbol: c.symbol, name: c.name, thumb: c.thumb, sugg: [] });
      renderTyped();
      const nx = $('typed-rows').querySelectorAll('.tamt')[typed.rows.indexOf(r)];
      if (nx) nx.focus();
    });
    list.append(b);
  }
  field.append(list);
}

function specOf() {
  const used = typed.rows.filter((r) => r.id);
  if (!used.length) return { err: 'Pick a coin from the list' };
  const parts = [];
  for (const r of used) {
    const n = Number(String(r.amount).replace(',', '.'));
    if (!(n > 0) || !Number.isFinite(n)) return { err: 'Type an amount for ' + (r.symbol || r.id) };
    parts.push(r.id + ':' + String(n));
  }
  return { spec: parts.join(',') };
}

function checkTyped() {
  const s = specOf();
  if (s.err) return showError(s.err);
  loadCoins(s.spec, true);
}

async function loadCoins(spec, push) {
  showError('');
  const run = ++state.run;
  const go = $('typed-go');
  go.disabled = true; go.textContent = 'Checking...';
  try {
    if (document.querySelector('.mode [data-mode="coins"]').getAttribute('aria-pressed') !== 'true') setMode('coins');
    const w = await api('/api/manual?items=' + encodeURIComponent(spec));
    if (run !== state.run) return;
    if (!w.holdings || !w.holdings.length) { const e = new Error('No coins found'); e.code = 'EMPTY'; throw e; }
    // fill the rows from the answer so a shared link shows names
    typed.rows = w.holdings.map((h) => newRow({ id: h.mint, symbol: h.symbol, name: h.name, thumb: h.image, amount: String(h.amount) }));
    renderTyped();
    state.rows = new Map();
    present(w, 'Your coins', null, null);
    state.manual = spec;
    if (push) history.pushState({ coins: spec }, '', '?coins=' + encodeURIComponent(spec).replace(/%3A/gi, ':').replace(/%2C/gi, ','));
    await checkAll(w, run);
  } catch (e) {
    if (run !== state.run) return;
    const m = mapError(e);
    showError(m.msg, m.retry ? () => loadCoins(spec, push) : null);
  } finally {
    if (run === state.run) { go.disabled = false; go.textContent = 'Check'; }
  }
}

for (const b of document.querySelectorAll('.mode button')) b.addEventListener('click', () => setMode(b.dataset.mode));
$('typed-add').addEventListener('click', () => {
  if (typed.rows.length >= MAX_ROWS) return;
  typed.rows.push(newRow());
  renderTyped();
  const ins = $('typed-rows').querySelectorAll('.tin:not(.tamt)');
  if (ins.length) ins[ins.length - 1].focus();
});
$('typed-go').addEventListener('click', checkTyped);
