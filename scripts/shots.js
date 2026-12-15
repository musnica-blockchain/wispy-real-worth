'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const demo = require('../test/demoServer');

const base = process.argv[2] || 'http://localhost:3417';
const out = path.join(__dirname, '..', 'screenshots');

const settle = (page) => page.evaluate(() => document.fonts.ready).then(() => page.waitForTimeout(1500));
const scrollThrough = async (page) => {
  for (let y = 0; y < 4000; y += 350) {
    await page.evaluate((v) => window.scrollTo(0, v), y);
    await page.waitForTimeout(220);
  }
  await page.waitForTimeout(1600);
};

(async () => {
  const exe = demo.chromeExe();
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  fs.mkdirSync(out, { recursive: true });
  const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(out, name), ...opts });

  const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
  const d = await desk.newPage();
  await d.goto(base + '/', { waitUntil: 'networkidle' });
  await settle(d);
  await shot(d, '1-start-desktop.png');

  await d.goto(base + '/?sample=ens', { waitUntil: 'networkidle' });
  await settle(d);
  await scrollThrough(d);
  await d.evaluate(() => window.scrollTo(0, 0));
  await d.evaluate(() => document.querySelector('#result').scrollIntoView());
  await d.waitForTimeout(600);
  await shot(d, '2-wallet-desktop.png');

  await d.evaluate(() => {
    const row = [...document.querySelectorAll('.coin-row')].find((n) => n.textContent.includes('ETH')) || document.querySelector('.coin-row');
    row.click();
  });
  await d.waitForTimeout(4500);
  await shot(d, '3-coin-desktop.png');

  await d.goto(base + '/?coins=bitcoin:0.5,ethereum:3,solana:20', { waitUntil: 'networkidle' });
  await d.waitForTimeout(9000);
  await scrollThrough(d);
  await d.evaluate(() => window.scrollTo(0, 0));
  await shot(d, '6-typed-desktop.png');
  await desk.close();

  const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ph.newPage();
  await p.goto(base + '/?sample=ens', { waitUntil: 'networkidle' });
  await settle(p);
  await p.evaluate(() => document.querySelector('#mobile-view').scrollIntoView());
  await p.waitForTimeout(1200);
  await shot(p, '4-result-phone.png');
  await p.evaluate(() => {
    const cards = [...document.querySelectorAll('.deck-card')];
    const c = cards.find((x) => x.querySelector('.cp')) || cards[1];
    c.scrollIntoView({ inline: 'start', block: 'nearest' });
  });
  await p.waitForTimeout(1400);
  await shot(p, '5-chunks-phone.png');
  await ph.close();
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
