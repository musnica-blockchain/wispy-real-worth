'use strict';
// Takes the README screenshots with Playwright (desktop 1280 + phone 390), from the REAL answers recorded in test/fixtures/demo
// (scripts/record.js, 11 Dec 2026), so it needs no API quota.   npm run shots
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const demo = require('../test/demoServer');

const out = path.join(__dirname, '..', 'screenshots');
(async () => {
  if (!demo.has()) throw new Error('No recorded answers: run  node scripts/record.js  first');
  const d = await demo.start();
  const exe = demo.chromeExe();
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  fs.mkdirSync(out, { recursive: true });
  const sizes = [['desktop', { width: 1280, height: 900 }, 1], ['phone', { width: 390, height: 844 }, 2]];
  for (const [name, viewport, scale] of sizes) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale });
    const page = await ctx.newPage();
    const save = async (n, opts) => { await page.evaluate(() => document.fonts.ready); const f = path.join(out, n + '-' + name + '.png'); await page.screenshot({ path: f, ...opts }); console.log('saved', path.relative(process.cwd(), f)); };
    await page.goto(d.url + '/', { waitUntil: 'networkidle' });
    await save('1-start', {});
    await page.goto(d.url + '/?wallet=' + d.address, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('.coin.pending').length === 0 && document.querySelector('.coin'), null, { timeout: 30000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await save('2-wallet', { fullPage: name === 'phone' ? false : false });
    // the exit plan opened on the first coin that needs more than a day, then the proof panel
    await page.evaluate(() => { const d = [...document.querySelectorAll('details.more')].find((x) => x.closest('.coin').querySelector('.exit b') && !/about a day/.test(x.closest('.coin').querySelector('.exit b').textContent)) || document.querySelector('details.more'); if (d) { d.open = true; d.scrollIntoView({ block: 'center' }); } });
    await save('3-exit-plan', {});
    await page.locator('#proof').scrollIntoViewIfNeeded();
    await page.evaluate(() => document.querySelector('h2').scrollIntoView({ block: 'start' }));
    await save('4-proof', {});
    await ctx.close();
  }
  await browser.close(); d.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
