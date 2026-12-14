'use strict';
// Landing content (real recorded numbers only), "Your wallets" (this browser only) and read-only wallet connect.
const RECS = {};
const LS_KEY = 'rw.wallets';

function usdShort(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  const f = (v, u) => '$' + (v >= 100 ? Math.round(v) : v.toFixed(1)) + u;
  if (a >= 1e9) return f(a / 1e9, 'B');
  if (a >= 1e6) return f(a / 1e6, 'M');
  if (a >= 1e4) return f(a / 1e3, 'K');
  return usd(n);
}

function chainOf(address) {
  const r = RECS[address];
  const c = r && r.wallet && r.wallet.chain;
  if (c && c !== 'solana' && c !== 'evm') return c in CHAIN_LABELS ? CHAIN_LABELS[c] : c.charAt(0).toUpperCase() + c.slice(1);
  return /^0x/i.test(address) ? 'Ethereum' : 'Solana';
}

function sampleNums(s) {
  const rec = RECS[s.address];
  if (!rec || !rec.wallet) return null;
  const st = computeStats(rec.wallet, new Map(Object.entries(rec.tokens || {})), 10);
  if (!(st.shown > 0)) return null;
  return { shown: st.shown, real: st.real, pct: st.lossPct };
}

function numsLine(n) {
  const row = el('span', 'tile-nums');
  row.append(el('span', 'tile-v', usdShort(n.shown) + ' → ' + usdShort(n.real)));
  row.append(el('span', n.pct >= 0.05 ? 'tile-pct down' : 'tile-pct', lossPctFmt(n.pct)));
  return row;
}

function sampleTile(s, cls, dup) {
  const b = el('button', cls);
  b.type = 'button';
  b.dataset.sampleId = s.id;
  if (dup) { b.tabIndex = -1; }
  const head = el('span', 'tile-head');
  head.append(el('span', 'tile-name', s.label), el('span', 'chain-tag', chainOf(s.address)));
  b.append(head);
  const n = sampleNums(s);
  b.append(n ? numsLine(n) : el('span', 'tile-nums muted', 'No data'));
  b.addEventListener('click', () => loadSample(s));
  return b;
}

async function initLanding(samples) {
  await Promise.all(samples.map(async (s) => {
    try { RECS[s.address] = await api('/samples/' + s.address + '.json'); } catch (e) { /* tile shows No data */ }
  }));
  for (const s of samples) $('samples').append(sampleTile(s, 'tile', false));
  const track = $('strip-track');
  for (let k = 0; k < 2; k++) {
    const half = el('div', 'strip-half');
    if (k) half.setAttribute('aria-hidden', 'true');
    for (const s of samples) half.append(sampleTile(s, 'strip-item', k === 1));
    track.append(half);
  }
  const strip = $('strip');
  strip.addEventListener('touchstart', () => strip.classList.add('hold'), { passive: true });
  strip.addEventListener('touchend', () => setTimeout(() => strip.classList.remove('hold'), 1800), { passive: true });
  renderYours();
  syncControls();
}

// landing is for the start page only
new MutationObserver(() => { $('landing').hidden = !$('result').hidden; }).observe($('result'), { attributes: true, attributeFilter: ['hidden'] });

// ---- Your wallets (localStorage, this browser only) ----
function readYours() {
  try {
    const a = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    return Array.isArray(a) ? a.filter((x) => x && typeof x.a === 'string' && Number.isFinite(x.real)) : [];
  } catch (e) { return []; }
}

function saveChecked(stats) {
  if (!state.wallet || state.recordedAt || !stats.allSettled || stats.want === 0 || state.savedRun === state.run) return;
  if (!(stats.shown > 0)) return;
  state.savedRun = state.run;
  try {
    const list = readYours();
    const old = list.find((x) => x.a === state.address);
    let chg = old && Number.isFinite(old.chg) ? old.chg : null;
    if (old && old.real > 0 && Math.abs(stats.real - old.real) > 0.005) chg = ((stats.real - old.real) / old.real) * 100;
    const entry = { a: state.address, real: stats.real, shown: stats.shown, chg, t: Date.now() };
    const next = [entry, ...list.filter((x) => x.a !== state.address)].slice(0, 5);
    localStorage.setItem(LS_KEY, JSON.stringify(next));
  } catch (e) { /* storage blocked: nothing is remembered */ }
  renderYours();
}

function renderYours() {
  const list = readYours();
  $('yours').hidden = !list.length;
  const g = $('yours-grid');
  g.replaceChildren();
  for (const x of list) {
    const b = el('button', 'tile yours-tile');
    b.type = 'button';
    b.title = x.a;
    b.append(el('span', 'tile-name', shortAddr(x.a)));
    const row = el('span', 'tile-nums');
    row.append(el('span', 'tile-v', usdShort(x.real)));
    if (x.chg != null && Number.isFinite(x.chg)) {
      const up = x.chg >= 0;
      row.append(el('span', 'tile-pct ' + (up ? 'up' : 'down'), (up ? '+' : '−') + pctFmt(Math.abs(x.chg))));
    }
    b.append(row);
    b.addEventListener('click', () => loadWallet(x.a));
    g.append(b);
  }
}
$('yours-clear').addEventListener('click', () => {
  try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
  renderYours();
});

// ---- Connect wallet: reads the public address only; never signs, never sends ----
const evmProviders = new Map();
window.addEventListener('eip6963:announceProvider', (e) => {
  const d = e && e.detail;
  if (d && d.info && d.provider && d.info.uuid) evmProviders.set(d.info.uuid, d);
});
function askEvm() { window.dispatchEvent(new Event('eip6963:requestProvider')); }
askEvm();

function foundWallets() {
  const out = [];
  const seen = new Set();
  const add = (name, chain, p, icon) => {
    if (!p || seen.has(p + chain)) return;
    seen.add(p + chain);
    out.push({ name, chain, p, icon });
  };
  const solAdd = (name, p) => { if (p && typeof p.connect === 'function') add(name, 'Solana', p); };
  solAdd('Phantom', window.phantom && window.phantom.solana);
  solAdd('Solflare', window.solflare);
  solAdd('Backpack', window.backpack);
  const s = window.solana;
  if (s && ![window.phantom && window.phantom.solana, window.solflare, window.backpack].includes(s)) {
    solAdd(s.isPhantom ? 'Phantom' : s.isSolflare ? 'Solflare' : 'Solana wallet', s);
  }
  const known = new Set();
  for (const d of evmProviders.values()) {
    known.add(d.provider);
    add(String(d.info.name || 'Wallet').slice(0, 24), 'EVM', d.provider, typeof d.info.icon === 'string' && d.info.icon.startsWith('data:image/') ? d.info.icon : null);
  }
  const eth = window.ethereum;
  if (eth && !known.has(eth) && typeof eth.request === 'function') {
    add(eth.isMetaMask ? 'MetaMask' : eth.isRabby ? 'Rabby' : eth.isCoinbaseWallet ? 'Coinbase Wallet' : 'Browser wallet', 'EVM', eth);
  }
  return out;
}

function isPhone() { return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''); }

function deepLinks() {
  const u = encodeURIComponent(location.href);
  const o = encodeURIComponent(location.origin);
  return [
    ['Phantom', 'https://phantom.app/ul/browse/' + u + '?ref=' + o],
    ['Solflare', 'https://solflare.com/ul/v1/browse/' + u + '?ref=' + o],
    ['MetaMask', 'https://metamask.app.link/dapp/' + location.host + location.pathname + location.search]
  ];
}

function closeMenu() {
  $('wmenu').hidden = true;
  $('connect-btn').setAttribute('aria-expanded', 'false');
}

async function connectWith(w) {
  closeMenu();
  showError('');
  try {
    let addr = '';
    if (w.chain === 'Solana') {
      const r = await w.p.connect();
      const pk = (r && r.publicKey) || w.p.publicKey;
      addr = pk ? pk.toString() : '';
    } else {
      const acc = await w.p.request({ method: 'eth_requestAccounts' });
      addr = Array.isArray(acc) && acc[0] ? String(acc[0]) : '';
    }
    if (!addr) throw new Error('none');
    $('addr').value = addr;
    loadWallet(addr);
  } catch (e) {
    showError(e && (e.code === 4001 || /reject|denied|cancel/i.test(String(e.message))) ? 'Connection cancelled' : 'Could not connect the wallet');
  }
}

function openMenu() {
  askEvm();
  const m = $('wmenu');
  m.replaceChildren();
  const found = foundWallets();
  for (const w of found) {
    const b = el('button', 'wm-item');
    b.type = 'button';
    if (w.icon) {
      const i = el('img', 'wm-icon');
      i.src = w.icon; i.alt = ''; i.width = 20; i.height = 20;
      b.append(i);
    } else b.append(el('span', 'wm-icon wm-ph', w.name.slice(0, 1)));
    b.append(el('span', 'wm-name', w.name), el('span', 'chain-tag', w.chain));
    b.addEventListener('click', () => connectWith(w));
    m.append(b);
  }
  if (!found.length) {
    if (isPhone()) {
      for (const [name, href] of deepLinks()) {
        const a = el('a', 'wm-item', 'Open in ' + name);
        a.href = href;
        m.append(a);
      }
    } else m.append(el('div', 'wm-none', 'No wallet found'));
  }
  m.hidden = false;
  $('connect-btn').setAttribute('aria-expanded', 'true');
}

$('connect-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  if ($('wmenu').hidden) openMenu(); else closeMenu();
});
document.addEventListener('click', (e) => { if (!$('wmenu').contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
