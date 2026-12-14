'use strict';
// Browser check: huge injected values never overlap or overflow (320-1920 px, plus a phone showing the 980 px desktop site).
const test = require('node:test');
const assert = require('node:assert/strict');
const demo = require('./demoServer');
let chromium = null;
try { ({ chromium } = require('playwright-core')); } catch (e) { /* optional dev dependency */ }
const skip = !chromium || !demo.has() || !demo.chromeExe() ? 'needs playwright-core, Chromium and recorded answers' : false;
const MONEY = ['shown', 'real', 'liquidity', 'volume24', 'volume7', 'perDayUsd', 'chunkedRealUsd', 'savedUsd'];

function scale(o, k) {
  const c = JSON.parse(JSON.stringify(o));
  (function walk(x) { if (x && typeof x === 'object') for (const key of Object.keys(x)) { if (MONEY.includes(key) && typeof x[key] === 'number') x[key] *= k; else walk(x[key]); } })(c);
  return c;
}

test('huge values: every number fits its box and none overlap', { skip }, async () => {
  const d = await demo.start();
  const browser = await chromium.launch({ executablePath: demo.chromeExe(), chromiumSandbox: false });
  const sel = '.stat-value, .chunks-days, .keep-val, .cell-num, .m-stat-val, .m-chunks-days, .m-top-real, .m-coin-cell-val, .m-coin-extra .v, .detail-v';
  try {
    for (const k of [1e4, 1e7]) {
      for (const w of [320, 390, 640, 768, 980, 1280, 1920]) {
        const ctx = await browser.newContext(w === 980 ? { viewport: { width: 980, height: 1800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: w, height: 900 } });
        const page = await ctx.newPage();
        await page.route('**/api/wallet*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(scale(d.wallet, k)) }));
        await page.route('**/api/token*', async (r) => {
          const mint = new URL(r.request().url()).searchParams.get('mint');
          const t = d.tokens[mint];
          return t && !t.error ? r.fulfill({ contentType: 'application/json', body: JSON.stringify(scale(t, k)) }) : r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"x"}' });
        });
        await page.goto(d.url + '/?wallet=' + d.address, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => document.querySelectorAll('.skel').length === 0 && !document.getElementById('result').hidden, null, { timeout: 30000 });
        await page.waitForTimeout(2300);
        const bad = await page.evaluate((s) => {
          const out = [];
          for (const n of document.querySelectorAll(s)) {
            if (n.offsetParent === null) continue;
            if (n.scrollWidth > n.clientWidth + 1) out.push('overflow ' + n.className + ' ' + n.textContent);
          }
          const vals = [...document.querySelectorAll('#desktop-view .stat-value, #desktop-view .stat-pct, .chunks-days, .keep-val')].filter((n) => n.offsetParent);
          const rect = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect(); };
          for (let i = 0; i < vals.length; i++) for (let j = i + 1; j < vals.length; j++) {
            const A = rect(vals[i]); const B = rect(vals[j]);
            if (A.width && B.width && A.left < B.right - 0.5 && B.left < A.right - 0.5 && A.top < B.bottom - 0.5 && B.top < A.bottom - 0.5) out.push('overlap ' + vals[i].id + ' ' + vals[j].id);
          }
          if (document.documentElement.scrollWidth > document.documentElement.clientWidth) out.push('page sideways scroll');
          return out;
        }, sel);
        assert.deepEqual(bad, [], `${w}px x${k}: ${bad.join(' | ')}`);
        await ctx.close();
      }
    }
  } finally { await browser.close(); d.server.close(); }
});
