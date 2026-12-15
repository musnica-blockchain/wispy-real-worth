'use strict';
// Browser check (Playwright + the real recorded answers): no page sideways scroll and nothing clipped from 360 px to 1920 px.
const test = require('node:test');
const assert = require('node:assert/strict');
const demo = require('./demoServer');
let chromium = null;
try { ({ chromium } = require('playwright-core')); } catch (e) { /* optional dev dependency */ }
const skip = !chromium || !demo.has() || !demo.chromeExe() ? 'needs playwright-core, Chromium and recorded answers (npm install; node scripts/record.js)' : false;

test('layout 360-1920: no horizontal page overflow, blocks and swipe deck fit', { skip }, async () => {
  const d = await demo.start();
  const browser = await chromium.launch({ executablePath: demo.chromeExe(), chromiumSandbox: false });
  try {
    for (const w of [360, 390, 768, 1280, 1920]) {
      const page = await (await browser.newContext({ viewport: { width: w, height: 800 } })).newPage();
      for (const url of ['/', '/?wallet=' + d.address]) {
        await page.goto(d.url + url, { waitUntil: 'networkidle' });
        if (url !== '/') {
          await page.waitForFunction(() => document.querySelectorAll('.skel').length === 0 && !document.getElementById('result').hidden, null, { timeout: 30000 });
        }
        const m = await page.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          const wide = [...document.querySelectorAll('body *')]
            .filter((e) => !e.closest('.deck') && !e.closest('.strip'))
            .filter((e) => {
              const r = e.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && (r.right > vw + 1 || r.left < -1);
            })
            .map((e) => e.tagName + '.' + e.className)
            .slice(0, 5);
          return {
            vw,
            sw: document.documentElement.scrollWidth,
            wide,
            rows: document.querySelectorAll('#coins-list .coin-item').length,
            cards: document.querySelectorAll('#deck .deck-card').length,
            pending: document.querySelectorAll('.skel').length
          };
        });
        assert.ok(m.sw <= m.vw, `${w}px ${url}: scrollWidth ${m.sw} > ${m.vw}`);
        assert.deepEqual(m.wide, [], `${w}px ${url}: elements outside the viewport`);
        if (url !== '/') {
          assert.ok(m.rows > 0 && m.cards >= 4 && m.pending === 0);
        }
      }
      await page.context().close();
    }
  } finally { await browser.close(); d.server.close(); }
});

test('desktop shows numbers, pace and sort switches, coin drawer, and clean copy', { skip }, async () => {
  const d = await demo.start();
  const browser = await chromium.launch({ executablePath: demo.chromeExe(), chromiumSandbox: false });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

    await page.goto(d.url + '/?wallet=' + d.address, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('.skel').length === 0 && !document.getElementById('result').hidden, null, { timeout: 30000 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(1400);

    const text = await page.locator('body').innerText();
    assert.match(text, /What is your wallet really worth\?/);
    assert.match(text, /Wallet shows/);
    assert.match(text, /Really worth/);
    assert.match(text, /You lose/);
    assert.match(text, /Sell in chunks/);
    assert.match(text, /I accept losing at most/);
    assert.doesNotMatch(text, /Faster|Balanced|Safest/);
    assert.match(text, /Data provided by CoinGecko/);
    assert.doesNotMatch(text, /% of daily volume|% of volume/i);
    assert.doesNotMatch(text, /!/);

    const readDays = () => page.locator('#cp-desktop .cp-days').innerText();
    const d0 = await readDays();
    await page.locator('#cp-desktop .cp-chip', { hasText: 'Any' }).click();
    assert.equal(await page.locator('#cp-desktop .cp-chip', { hasText: 'Any' }).getAttribute('aria-pressed'), 'true');
    assert.equal(await readDays(), 'Today');
    assert.notEqual(d0, 'Today');
    await page.click('#desktop-view [data-sort="trapped"]');
    assert.equal(await page.getAttribute('#desktop-view [data-sort="trapped"]', 'aria-pressed'), 'true');

    // Click a coin row: the coin page opens with the numbers, then closes on Escape
    await page.locator('#coins-list button.coin-row').first().click();
    await page.waitForSelector('#coinpg:not([hidden]) .cp-nums');
    const pgText = await page.locator('#coinpg').innerText();
    assert.match(pgText, /Holds/);
    assert.match(pgText, /Can sell now/);
    assert.match(pgText, /You lose/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#coinpg').isHidden(), true);

    // Any text is sent to the server; its error text is shown as it is
    await page.fill('#addr', 'not-a-wallet');
    await page.click('#btn');
    await page.waitForFunction(() => document.getElementById('err').innerText.trim() !== '');
    assert.equal(await page.locator('#err').innerText(), 'Paste a Solana wallet address (32 to 44 letters and numbers).'); // the server's own text

    assert.equal(errors.length, 0, errors.join('; '));
  } finally { await browser.close(); d.server.close(); }
});

test('phone swipe deck and recorded sample pill + refresh work cleanly', { skip }, async () => {
  const d = await demo.start();
  const browser = await chromium.launch({ executablePath: demo.chromeExe(), chromiumSandbox: false });
  try {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const calls = [];
    page.on('request', (r) => { if (r.url().includes('/api/')) calls.push(r.url()); });

    await page.goto(d.url + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#samples .tile');
    const buttons = await page.locator('#samples button').count();
    assert.ok(buttons >= 2, 'at least two sample tiles');

    await page.locator('#samples button').first().click();
    await page.waitForSelector('#deck .deck-card');
    assert.equal(calls.length, 0, 'no live api call for a recorded sample');
    assert.equal(await page.locator('.skel').count(), 0);

    const text = await page.locator('#mobile-view').innerText();
    assert.match(text, /Saved \d+ [A-Z][a-z]{2}/);
    assert.match(text, /Refresh/);
    assert.match(text, /Wallet shows/);
    assert.match(text, /Really worth/);
    assert.match(page.url(), /\?sample=/);

    const m = await page.evaluate(() => ({
      vw: document.documentElement.clientWidth,
      sw: document.documentElement.scrollWidth,
      cards: document.querySelectorAll('#deck .deck-card').length,
      dots: document.querySelectorAll('#deck-dots .deck-dot').length
    }));
    assert.ok(m.sw <= m.vw, 'no sideways page scroll');
    assert.equal(m.cards, m.dots, 'one dot per card');
    assert.ok(m.cards >= 4, 'at least 4 cards in deck');

    // Click dot 2 and check deck scrolls
    await page.locator('#deck-dots .deck-dot').nth(1).click();
    await page.waitForTimeout(450);
    const scrollLeft = await page.evaluate(() => document.getElementById('deck').scrollLeft);
    assert.ok(scrollLeft > 200, 'clicking dot scrolls swipe deck');

    // Refresh button triggers live API call
    await page.locator('#deck [data-refresh]').click();
    await page.waitForFunction(() => !document.querySelector('#deck [data-refresh]'));
    assert.ok(calls.some((u) => u.includes('/api/wallet')), 'refresh calls the live api');
    assert.ok(calls.some((u) => u.includes('/api/token') && u.includes('network=solana')), 'token api passes network param');
    assert.equal(errors.length, 0, errors.join('; '));
  } finally { await browser.close(); d.server.close(); }
});
