const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const puppeteer = require('puppeteer');

(async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/glasses.svg') {
      res.setHeader('content-type', 'image/svg+xml');
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="440" height="280" viewBox="0 0 440 280"><rect width="440" height="280" fill="#eee"/><path d="M45 95h125q30 0 36 34l-10 67q-6 24-30 24H90q-29 0-35-27zM235 129q7-34 36-34h124l-10 98q-5 27-34 27h-77q-24 0-30-24zM200 125q20-20 40 0" fill="#222" stroke="#111" stroke-width="12"/></svg>');
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Sunglasses product page</title><main><article class="product-card"><h2>Stylish sunglasses</h2><img id="glasses" alt="Polarized sunglasses" src="/glasses.svg" style="width:440px;height:280px"></article></main>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    pipe: true,
    enableExtensions: [path.join(process.cwd(), 'extension')],
  });
  try {
    const page = await browser.newPage();
    page.on('console', message => { if (message.type() === 'error') console.error('PAGE ERROR:', message.text()); });
    await page.goto(origin);
    await page.waitForFunction(() => !!document.querySelector('#lumen-floating-tryon-badge'), {timeout: 10000});
    const box = await page.$eval('#glasses', img => { const r = img.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; });
    await page.mouse.move(box.x, box.y);
    await page.waitForFunction(() => document.querySelector('#lumen-floating-tryon-badge')?.classList.contains('lumen-visible'), {timeout: 5000});
    await page.click('#lumen-floating-tryon-badge');
    await page.waitForSelector('#lumen-floating-mirror', {timeout: 10000});
    console.log('PASS: real extension content script injects, image hover reveals button, and click opens mirror.');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
