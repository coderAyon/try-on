const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');
const { JSDOM } = require('jsdom');

(async () => {
  console.log('Launching product cutout browser…');
  const browser = await puppeteer.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage();
    await page.setContent('<html><body></body></html>');
    const bundle = buildSync({
      entryPoints: ['extension/src/content/inPageMirror.ts'],
      bundle: true, write: false, format: 'iife', globalName: 'MirrorTest',
    }).outputFiles[0].text;
    await page.addScriptTag({ content: bundle });
    fs.mkdirSync('scratch', { recursive: true });
    const fixtures = [['front','scripts/fixtures/rayban-2140-front.jpg'], ['quarter','scripts/fixtures/rayban-2140-quarter.jpg'], ...['aviator','cat-eye','rectangle','round','square','wayfarer'].map(name => [name, 'public/models/reference-frames/' + name + '.png'])];
    const failures = [];
    for (const [name, file] of fixtures) {
      try {
      const url = 'data:image/' + (file.endsWith('.png') ? 'png' : 'jpeg') + ';base64,' + fs.readFileSync(file).toString('base64');
      const result = await page.evaluate(async url => {
        const image = new Image(); image.src = url; await image.decode();
        const mirror = MirrorTest.inPageMirror;
        const prepared = mirror.prepareFrame(image);
        const cutout = prepared.canvas;
        const geometry = prepared.geometry;
        const rgba = cutout.getContext('2d').getImageData(0, 0, cutout.width, cutout.height).data;
        let lowerPalePixels = 0;
        for (let y = Math.ceil(geometry.bridge.y + geometry.lensSpan * .42); y < cutout.height; y++) {
          for (let x = 0; x < cutout.width; x++) {
            const p = (y * cutout.width + x) * 4;
            if (rgba[p + 3] > 100 && Math.min(rgba[p], rgba[p + 1], rgba[p + 2]) > 155) lowerPalePixels++;
          }
        }
        // Render against a dark background so leftover white is conspicuous.
        const preview = document.createElement('canvas');
        preview.width = cutout.width + 40; preview.height = cutout.height + 40;
        const ctx = preview.getContext('2d');
        ctx.fillStyle = '#283b48'; ctx.fillRect(0, 0, preview.width, preview.height);
        ctx.drawImage(cutout, 20, 20);
        return {
          width: cutout.width, height: cutout.height, geometry, lowerPalePixels,
          preview: preview.toDataURL(), cutout: cutout.toDataURL(),
          // The bottom middle is the nose gap, which was solid white before.
          noseAlpha: cutout.getContext('2d').getImageData(Math.floor(cutout.width / 2), cutout.height - 8, 1, 1).data[3],
          glareAlpha: cutout.getContext('2d').getImageData(Math.floor(cutout.width * .85), Math.floor(cutout.height * .2), 1, 1).data[3],
        };
      }, url);
      fs.writeFileSync(`scratch/rayban-${name}-cutout.png`, Buffer.from(result.cutout.split(',')[1], 'base64'));
      fs.writeFileSync(`scratch/rayban-${name}-preview.png`, Buffer.from(result.preview.split(',')[1], 'base64'));
      if (name === 'front') {
        assert.ok(result.height / result.width < 0.37, 'The touching reflection must be removed');
        assert.equal(result.noseAlpha, 0, 'The enclosed white nose region must be transparent');
        assert.ok(Math.abs(result.geometry.bridge.x / result.width - 0.5) < 0.025);
      }
      if (name === 'cat-eye' || name === 'square') {
        assert(Math.abs(result.geometry.bridge.x / result.width - .5) < .10, name + ': optical centre cannot follow dark rim/arm pixels');
        assert(result.geometry.lensSpan / result.width > .40 && result.geometry.lensSpan / result.width < .64, name + ': fit uses both lens interiors');
        assert(Math.abs(result.geometry.roll) < .025, name + ': frontal source cannot acquire artificial roll');
      }
      if (name === 'aviator') assert.ok(result.glareAlpha > 100, 'Bright lens glare must not be cut out as background');
      if (name === 'quarter') assert(result.lowerPalePixels < 50, 'Studio reflection below a tilted lens must not render on the face');
      console.log(name, { width: result.width, height: result.height, geometry: result.geometry, noseAlpha: result.noseAlpha });
      } catch (error) { failures.push(name + ': ' + error.message); }
    }
    assert.deepEqual(failures, [], 'All visible two-lens product photos should be prepared');
    const checkerboard = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
      const ctx = canvas.getContext('2d');
      for (let y = 0; y < canvas.height; y += 24) for (let x = 0; x < canvas.width; x += 24) {
        ctx.fillStyle = ((x / 24 + y / 24) % 2) ? '#c8c8c8' : '#ededed';
        ctx.fillRect(x, y, 24, 24);
      }
      ctx.fillStyle = '#171717'; ctx.strokeStyle = '#070707'; ctx.lineWidth = 10;
      ctx.beginPath(); ctx.roundRect(100, 110, 180, 115, 34); ctx.roundRect(360, 110, 180, 115, 34); ctx.fill(); ctx.stroke();
      ctx.fillRect(275, 132, 90, 15);
      ctx.lineWidth = 12; ctx.beginPath(); ctx.moveTo(105, 118); ctx.lineTo(35, 93); ctx.stroke();
      const prepared = MirrorTest.inPageMirror.prepareFrame(canvas);
      const result = prepared.canvas.getContext('2d').getImageData(0, 0, prepared.canvas.width, prepared.canvas.height);
      let opaque = 0; for (let i = 3; i < result.data.length; i += 4) if (result.data[i] > 0) opaque++;
      return { width: prepared.canvas.width, height: prepared.canvas.height,
        inputWidth: canvas.width, inputHeight: canvas.height, coverage: opaque / (prepared.canvas.width * prepared.canvas.height) };
    });
    assert(checkerboard.width < checkerboard.inputWidth && checkerboard.height < checkerboard.inputHeight * .7,
      'Two-tone checkerboard background must not remain as a large opaque panel');
    assert(checkerboard.coverage > .05 && checkerboard.coverage < .75, 'Cutout must retain the sunglass foreground without its tiled background');
    console.log('checkerboard', checkerboard);
    console.log('PASS: real product photos and two-tone checkerboard backgrounds are prepared without image-specific rules');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
