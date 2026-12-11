'use strict';
// Browser check (Playwright + the real recorded answers): no sideways scroll and nothing clipped from 360 px to 1920 px.
const test = require('node:test');
const assert = require('node:assert/strict');
const demo = require('./demoServer');
let chromium = null;
try { ({ chromium } = require('playwright-core')); } catch (e) { /* optional dev dependency */ }
const skip = !chromium || !demo.has() || !demo.chromeExe() ? 'needs playwright-core, Chromium and recorded answers (npm install; node scripts/record.js)' : false;

test('layout 360-1920: no horizontal overflow, cards fit, numbers visible', { skip }, async () => {
  const d = await demo.start();
  const browser = await chromium.launch({ executablePath: demo.chromeExe() });
  try {
    for (const w of [360, 390, 768, 1280, 1920]) {
      const page = await (await browser.newContext({ viewport: { width: w, height: 800 } })).newPage();
      for (const url of ['/', '/?wallet=' + d.address]) {
        await page.goto(d.url + url, { waitUntil: 'networkidle' });
        if (url !== '/') await page.waitForFunction(() => document.querySelectorAll('.coin.pending').length === 0 && document.querySelector('.coin'), null, { timeout: 30000 });
        const m = await page.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          const wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1); }).map((e) => e.tagName + '.' + e.className).slice(0, 5);
          return { vw, sw: document.documentElement.scrollWidth, wide, cards: document.querySelectorAll('.coin').length, pending: document.querySelectorAll('.coin.pending').length };
        });
        assert.ok(m.sw <= m.vw, `${w}px ${url}: scrollWidth ${m.sw} > ${m.vw}`);
        assert.deepEqual(m.wide, [], `${w}px ${url}: elements outside the viewport`);
        if (url !== '/') { assert.ok(m.cards > 0 && m.pending === 0); }
      }
      await page.context().close();
    }
  } finally { await browser.close(); d.server.close(); }
});

test('the page shows the numbers and the required wording', { skip }, async () => {
  const d = await demo.start();
  const browser = await chromium.launch({ executablePath: demo.chromeExe() });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(d.url + '/?wallet=' + d.address, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('.coin.pending').length === 0 && document.querySelector('.coin'), null, { timeout: 30000 });
    const text = await page.locator('body').innerText();
    assert.match(text, /Real worth if sold today/); assert.match(text, /Shown value/); assert.match(text, /Proof panel/); assert.match(text, /Data by CoinGecko API/); assert.match(text, /not advice/);
    assert.doesNotMatch(text, /\byou should (sell|buy)\b|\bsafe to\b|\bdump\b/i);
    await page.click('[data-pct="20"]');
    assert.equal(await page.getAttribute('[data-pct="20"]', 'aria-pressed'), 'true');
    await page.click('[data-sort="trapped"]');
    assert.equal(errors.length, 0, errors.join('; '));
  } finally { await browser.close(); d.server.close(); }
});

test('a sample button opens a recorded real answer at once, labelled as recorded, with a way to run it live', { skip }, async () => {
  const d = await demo.start();
  const browser = await chromium.launch({ executablePath: demo.chromeExe() });
  try {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    const calls = []; page.on('request', (r) => { if (r.url().includes('/api/')) calls.push(r.url()); });
    await page.goto(d.url + '/', { waitUntil: 'networkidle' });
    const buttons = await page.locator('#samples button').count();
    assert.ok(buttons >= 2, 'at least two sample buttons');
    await page.locator('#samples button').first().click();
    await page.waitForSelector('.coin');
    assert.equal(calls.length, 0, 'no live api call for a recorded sample');
    assert.equal(await page.locator('.coin.pending').count(), 0);
    const text = await page.locator('body').innerText();
    assert.match(text, /Recorded sample from/); assert.match(text, /Run it live now/); assert.match(text, /Real worth if sold today/);
    assert.match(page.url(), /\?sample=/);
    const m = await page.evaluate(() => ({ vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth }));
    assert.ok(m.sw <= m.vw, 'no sideways scroll');
    await page.locator('#rec button').click();
    await page.waitForFunction(() => document.getElementById('rec').hidden);
    assert.ok(calls.some((u) => u.includes('/api/wallet')), 'run it live calls the api');
    assert.equal(errors.length, 0, errors.join('; '));
  } finally { await browser.close(); d.server.close(); }
});
