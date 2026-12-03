const assert = require('node:assert/strict');
const fs = require('node:fs');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

(async () => {
  const browser = await puppeteer.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage();
    await page.setContent('<html><body></body></html>');
    await page.addScriptTag({ content: buildSync({
      entryPoints: ['extension/src/content/inPageMirror.ts'], bundle: true,
      write: false, format: 'iife', globalName: 'MirrorTest',
    }).outputFiles[0].text });
    const checks = await page.evaluate(() => {
      const results = [];
      for (const shape of ['round', 'rectangle', 'aviator', 'cat-eye']) {
        for (const background of ['white', 'transparent', 'dark']) {
          const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 380;
          const c = canvas.getContext('2d');
          if (background !== 'transparent') {
            c.fillStyle = background === 'white' ? '#f2f2f2' : '#151515';
            c.fillRect(0, 0, 720, 380);
          }
          function lens(x, y, sx, sy, reflection = false) {
            c.save(); c.translate(x, y); c.scale(sx, sy);
            c.fillStyle = reflection ? '#cacaca' : '#465446';
            c.strokeStyle = reflection ? '#ddd' : '#a87c43'; c.lineWidth = 9;
            c.beginPath();
            if (shape === 'round') c.ellipse(0, 0, 75, 68, 0, 0, Math.PI * 2);
            if (shape === 'rectangle') c.roundRect(-78, -50, 156, 100, 18);
            if (shape === 'aviator') {
              c.moveTo(-78, -45); c.bezierCurveTo(-15, -90, 80, -60, 80, -15);
              c.bezierCurveTo(70, 100, -70, 80, -78, -45);
            }
            if (shape === 'cat-eye') {
              c.moveTo(-90, -65); c.quadraticCurveTo(10, -40, 80, -45);
              c.bezierCurveTo(90, 80, -70, 80, -90, -65);
            }
            c.closePath(); c.fill(); c.stroke(); c.restore();
          }
          // Rear temples and unequal projected lens sizes must not define fit.
          c.strokeStyle = '#a87c43'; c.lineWidth = 12;
          c.beginPath(); c.moveTo(155, 135); c.lineTo(290, 65); c.lineTo(350, 110); c.stroke();
          c.beginPath(); c.moveTo(425, 140); c.lineTo(655, 100); c.lineTo(670, 230); c.stroke();
          lens(220, 285, .86, .7, true); lens(420, 303, 1.1, .7, true);
          c.strokeStyle = '#a87c43'; c.lineWidth = 12;
          c.beginPath(); c.moveTo(270, 145); c.quadraticCurveTo(315, 120, 350, 160); c.stroke();
          lens(220, 170, .86, .86); lens(420, 190, 1.1, 1.1);
          try {
            const m = MirrorTest.inPageMirror;
            // Exercise the same preparation method as selecting a product.
            const prepared = typeof m.prepareFrame === 'function'
              ? m.prepareFrame(canvas)
              : { canvas: m.removeBackground(canvas), geometry: null };
            const g = prepared.geometry || m.analyzeEyewearGeometry(prepared.canvas);
          results.push({ shape, background, width: prepared.canvas.width, height: prepared.canvas.height,
              eyeRatio: g.lensSpan / prepared.canvas.width, roll: g.roll,
              templesEstimated: !!g.templesEstimated,
              quality: g.quality, sourceAspect: canvas.width / canvas.height,
              preparedAspect: prepared.canvas.width / prepared.canvas.height });
          } catch (error) { results.push({ shape, background, error: String(error) }); }
        }
      }
      // A bright/clear frame may have no dark lens pixels. It should still load
      // with a transparent source cutout and honest approximate anchors.
      const bright = document.createElement('canvas'); bright.width = 640; bright.height = 320;
      const b = bright.getContext('2d'); b.fillStyle = '#1c2530'; b.fillRect(0, 0, 640, 320);
      b.strokeStyle = '#f4f0d8'; b.lineWidth = 12;
      b.beginPath(); b.roundRect(80, 90, 190, 120, 40); b.roundRect(370, 90, 190, 120, 40); b.stroke();
      b.beginPath(); b.moveTo(270, 110); b.quadraticCurveTo(320, 75, 370, 110); b.stroke();
      const fallback = MirrorTest.inPageMirror.prepareFrame(bright);
      results.push({ shape: 'bright-frame-fallback', background: 'dark', width: fallback.canvas.width,
        height: fallback.canvas.height, eyeRatio: fallback.geometry.lensSpan / fallback.canvas.width,
        roll: fallback.geometry.roll, templesEstimated: !!fallback.geometry.templesEstimated, quality: fallback.geometry.quality,
        sourceAspect: bright.width / bright.height, preparedAspect: fallback.canvas.width / fallback.canvas.height });

      // A compact front-only product image has no visible rear arm tails; the
      // model should add fitted, explicitly estimated temples to make it wearable.
      const frontOnly = document.createElement('canvas'); frontOnly.width = 640; frontOnly.height = 320;
      const f = frontOnly.getContext('2d'); f.fillStyle = '#f4f4f4'; f.fillRect(0, 0, frontOnly.width, frontOnly.height);
      f.fillStyle = '#333'; f.strokeStyle = '#151515'; f.lineWidth = 10;
      f.beginPath(); f.roundRect(95, 105, 190, 110, 42); f.roundRect(355, 105, 190, 110, 42); f.fill(); f.stroke();
      f.beginPath(); f.moveTo(285, 135); f.quadraticCurveTo(320, 120, 355, 135); f.stroke();
      const frontOnlyPrepared = MirrorTest.inPageMirror.prepareFrame(frontOnly);
      results.push({ shape: 'front-only-needs-estimated-temples', background: 'white', width: frontOnlyPrepared.canvas.width,
        height: frontOnlyPrepared.canvas.height, eyeRatio: frontOnlyPrepared.geometry.lensSpan / frontOnlyPrepared.canvas.width,
        roll: frontOnlyPrepared.geometry.roll, templesEstimated: !!frontOnlyPrepared.geometry.templesEstimated,
        quality: frontOnlyPrepared.geometry.quality, sourceAspect: frontOnly.width / frontOnly.height,
        preparedAspect: frontOnlyPrepared.canvas.width / frontOnlyPrepared.canvas.height });

      // A 3/4 product shot may put the rear arm across the top of the front.
      // Keep the two filled lens bodies and remove the clearly separated arch.
      const raisedArm = document.createElement('canvas'); raisedArm.width = 720; raisedArm.height = 380;
      const r = raisedArm.getContext('2d'); r.fillStyle = '#f5f5f5'; r.fillRect(0, 0, raisedArm.width, raisedArm.height);
      r.fillStyle = '#27333b'; r.strokeStyle = '#111'; r.lineWidth = 12;
      r.beginPath(); r.roundRect(110, 135, 205, 130, 35); r.roundRect(405, 135, 205, 130, 35); r.fill(); r.stroke();
      r.beginPath(); r.moveTo(315, 155); r.quadraticCurveTo(360, 130, 405, 155); r.stroke();
      r.strokeStyle = '#111'; r.lineWidth = 15;
      r.beginPath(); r.moveTo(120, 135); r.quadraticCurveTo(235, 35, 360, 95); r.stroke();
      r.beginPath(); r.moveTo(610, 145); r.lineTo(700, 110); r.lineTo(705, 230); r.stroke();
      const armPrepared = MirrorTest.inPageMirror.prepareFrame(raisedArm);
      const armG = armPrepared.geometry;
      const armCtx = armPrepared.canvas.getContext('2d');
      const armRgba = armCtx.getImageData(0, 0, armPrepared.canvas.width, armPrepared.canvas.height).data;
      const pxAt = (u, v) => {
        const x = Math.round(armG.bridge.x + u * armG.lensSpan);
        const y = Math.round(armG.bridge.y + v * armG.lensSpan);
        if (x < 0 || x >= armPrepared.canvas.width || y < 0 || y >= armPrepared.canvas.height) return 0;
        return armRgba[(y * armPrepared.canvas.width + x) * 4 + 3];
      };
      let armApexAlpha = 0;
      for (let y = 0; y < armPrepared.canvas.height; y++) for (let x = 0; x < armPrepared.canvas.width; x++) {
        const u = (x - armG.bridge.x) / armG.lensSpan;
        const v = (y - armG.bridge.y) / armG.lensSpan;
        if (u > -.49 && u < -.37 && v < -.40 && v > -.52) {
          armApexAlpha = Math.max(armApexAlpha, armRgba[(y * armPrepared.canvas.width + x) * 4 + 3]);
        }
      }
      const lensCoreAlpha = Math.min(pxAt(-.48, 0), pxAt(.48, 0));
      results.push({ shape: 'raised-rear-arm-artifact', background: 'white', width: armPrepared.canvas.width,
        height: armPrepared.canvas.height, eyeRatio: armG.lensSpan / armPrepared.canvas.width, roll: armG.roll,
        rearArmsSeparated: !!armG.rearArmsSeparated, templesEstimated: !!armG.templesEstimated, quality: armG.quality,
        sourceAspect: raisedArm.width / raisedArm.height,
        preparedAspect: armPrepared.canvas.width / armPrepared.canvas.height,
        bridge: armG.bridge, lensSpan: armG.lensSpan,
        armApexAlpha, lensCoreAlpha });

      // Deliberately rotate a frontal product photo and add long rear arms.
      // Preprocessing should level the source in pixels, update its anchors,
      // and identify arms for replacement by the generated 3D temples.
      const tilted = document.createElement('canvas'); tilted.width = 720; tilted.height = 380;
      const t = tilted.getContext('2d'); t.fillStyle = '#f4f4f4'; t.fillRect(0, 0, tilted.width, tilted.height);
      t.save(); t.translate(360, 190); t.rotate(.18); t.translate(-360, -190);
      t.fillStyle = '#253344'; t.strokeStyle = '#c59b46'; t.lineWidth = 9;
      t.beginPath(); t.roundRect(115, 120, 175, 105, 42); t.roundRect(430, 120, 175, 105, 42); t.fill(); t.stroke();
      t.beginPath(); t.moveTo(290, 145); t.quadraticCurveTo(360, 125, 430, 145); t.stroke();
      t.beginPath(); t.moveTo(120, 145); t.lineTo(22, 85); t.moveTo(600, 145); t.lineTo(698, 85); t.stroke();
      t.restore();
      const normalized = MirrorTest.inPageMirror.prepareFrame(tilted);
      results.push({ shape: 'tilted-with-temples', background: 'white', width: normalized.canvas.width,
        height: normalized.canvas.height, eyeRatio: normalized.geometry.lensSpan / normalized.canvas.width,
        roll: normalized.geometry.roll, templesEstimated: !!normalized.geometry.templesEstimated,
        quality: normalized.geometry.quality, sourceAspect: tilted.width / tilted.height,
        preparedAspect: normalized.canvas.width / normalized.canvas.height });
      return results;
    });
    console.table(checks);
    for (const result of checks) {
      const label = `${result.shape}/${result.background}`;
      assert.ok(!result.error, `${label}: must prepare two visible lenses: ${result.error}`);
      if (result.shape === 'bright-frame-fallback') {
        assert.equal(result.quality, 'approximate', `${label}: use explicit approximate anchors when pixel segmentation has no dark lenses`);
        assert(result.width > 100 && result.height > 30, `${label}: retain the selected image instead of rejecting it`);
        continue;
      }
      if (result.shape === 'front-only-needs-estimated-temples') {
        assert(result.templesEstimated, `${label}: generate estimated fitted temples when the isolated front has no visible arms`);
        assert.equal(result.quality, 'approximate', `${label}: label invented hidden temples approximate`);
        continue;
      }
      if (result.shape === 'raised-rear-arm-artifact') {
        assert(result.templesEstimated, `${label}: replace the visible rear arm with a fitted 3D temple`);
        assert(result.armApexAlpha < 32, `${label}: do not keep the detached rear-arm arch on the front texture`);
        assert(result.lensCoreAlpha > 100, `${label}: preserve both original lens surfaces`);
        continue;
      }
      assert.ok(result.eyeRatio > .30 && result.eyeRatio < .66, `${label}: front-frame eye spacing must be measured after separating long temple tips`);
      assert.ok(Number.isFinite(result.roll) && Math.abs(result.roll) < .14, `${label}: source-frame tilt must be measurable and bounded`);
      assert.ok(result.preparedAspect > (result.templesEstimated ? 1.2 : 1.55),
        `${label}: retain the complete front silhouette while separating only long rear arms`);
      if (result.templesEstimated) assert.equal(result.quality, 'approximate', `${label}: mark reconstructed temple geometry as estimated`);
      assert.ok(['detected', 'approximate'].includes(result.quality), `${label}: expose whether optical anchors were detected or estimated`);
    }
    const normalized = checks.find(result => result.shape === 'tilted-with-temples');
    assert.ok(Math.abs(normalized.roll) < .02, 'Moderate source-photo tilt is removed before fitting');
    assert.ok(normalized.templesEstimated, 'Long source temples are separated for 3D reconstruction');
    console.log('PASS: 12 brand-independent shape/background cases, front-only temple generation, raised-arm separation, and tilt normalization');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
