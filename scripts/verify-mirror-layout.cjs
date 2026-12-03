const fs = require('fs');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');
const assert = require('node:assert/strict');

(async () => {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 850 });
    await page.setContent('<body style="background:#25262b"></body>');
    await page.addStyleTag({ content: fs.readFileSync('extension/src/content/overlay.css', 'utf8') });
    await page.addScriptTag({
      content: buildSync({
        entryPoints: ['extension/src/content/inPageMirror.ts'],
        bundle: true,
        write: false,
        format: 'iife',
        globalName: 'MirrorTest',
      }).outputFiles[0].text,
    });
    await page.evaluate(async () => {
      const mirror = MirrorTest.inPageMirror;
      mirror.landmarks.start = () => {};
      mirror.loadAndProcessFrame = async () => mirror.setStatus(null);
      await mirror.open({ frame: 'test', title: 'Sunglasses', brand: 'Eyewear' });
      mirror.applyRemoteDimensions(640, 480);
      mirror.cameraFailed = true;
      mirror.setCameraStatus('Camera test state');
    });
    await new Promise(resolve => setTimeout(resolve, 350));

    for (const width of [1200, 390]) {
      await page.setViewport({ width, height: 850 });
      const sizes = await page.evaluate(() => {
        const box = document.querySelector('.lumen-mirror-box');
        const viewport = document.querySelector('.lumen-mirror-viewport');
        const button = document.querySelector('#lumen-btn-camera');
        const groups = [...document.querySelector('.lumen-mirror-controls').children]
          .map(element => element.getBoundingClientRect().toJSON());
        return {
          width: box.getBoundingClientRect().width,
          height: box.getBoundingClientRect().height,
          viewportHeight: viewport.getBoundingClientRect().height,
          button: button.clientWidth,
          scroll: button.scrollWidth,
          groups,
        };
      });
      assert(sizes.width <= Math.min(520, width - 32), 'Mirror width must stay within its responsive cap');
      assert(sizes.button >= sizes.scroll, 'Camera button text must remain visible');
      assert(sizes.height <= 680, 'Mirror box must stay compact');
      assert(sizes.viewportHeight <= 380, 'Camera viewport must respect the height cap');
      for (let i = 0; i < sizes.groups.length; i++) {
        for (let j = i + 1; j < sizes.groups.length; j++) {
          const a = sizes.groups[i], b = sizes.groups[j];
          assert(!(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top), 'Toolbar groups overlap');
        }
      }
      await page.screenshot({ path: `scratch/mirror-ui-${width}.png` });
      console.log('PASS adjusted mirror layout', width, sizes.width, sizes.height, sizes.viewportHeight);
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
