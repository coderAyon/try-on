const assert = require('node:assert/strict');
const fs = require('node:fs');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

// Use measured product contours, then impose a known perspective transform.
// Confident polygon masks isolate geometry handling from model uncertainty.
(async () => {
  const browser = await puppeteer.launch({ headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: buildSync({ entryPoints: ['scripts/neural-preview-entry.ts'],
      bundle: true, write: false, format: 'iife', globalName: 'OpticalTest' }).outputFiles[0].text });
    const inputs = ['scripts/fixtures/rayban-2140-front.jpg', 'scripts/fixtures/rayban-2140-quarter.jpg',
      'public/models/reference-frames/rectangle.png', 'public/models/reference-frames/aviator.png',
      'public/models/reference-frames/cat-eye.png'].map(file => ({ file,
      source: `data:image/${file.endsWith('.jpg') ? 'jpeg' : 'png'};base64,${fs.readFileSync(file).toString('base64')}` }));
    const rows = await page.evaluate(async inputs => {
      const rows = [];
      const boundsCenter = lens => {
        const xs = lens.outer.map(p => p.x), ys = lens.outer.map(p => p.y);
        return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
      };
      const polygon = (context, points) => {
        context.beginPath(); points.forEach((p, i) => i ? context.lineTo(p.x, p.y) : context.moveTo(p.x, p.y));
        context.closePath(); context.fill();
      };
      for (const input of inputs) {
        const img = new Image(); img.src = input.source; await img.decode();
        const prepared = OpticalTest.prepareEyewear(img);
        if (prepared.geometry.lenses?.length !== 2) throw new Error(`${input.file}: no measured lens contours`);
        for (const strength of [-.42, 0, .42]) {
          const original = prepared.geometry;
          const k = strength / original.lensSpan;
          const transform = p => {
            const x = p.x - original.bridge.x, y = p.y - original.opticalPupilY, d = 1 + k * x;
            return { x: original.bridge.x + x / d + 200, y: original.opticalPupilY + y / d + 100 };
          };
          const lenses = original.lenses.map(lens => ({ ...lens, center: transform(lens.center),
            outer: lens.outer.map(transform), inner: lens.inner.map(transform) }));
          const centers = lenses.map(boundsCenter);
          const bridge = { x: (centers[0].x + centers[1].x) / 2, y: (centers[0].y + centers[1].y) / 2 };
          const lensSpan = Math.hypot(centers[1].x - centers[0].x, centers[1].y - centers[0].y);
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(Math.max(...lenses.flatMap(l => l.outer.map(p => p.x))) + 100);
          canvas.height = Math.ceil(Math.max(...lenses.flatMap(l => l.outer.map(p => p.y))) + 100);
          const context = canvas.getContext('2d');
          context.fillStyle = '#333'; lenses.forEach(l => polygon(context, l.outer));
          context.fillStyle = '#61717b'; lenses.forEach(l => polygon(context, l.inner));
          const candidates = lenses.map(lens => {
            const maskCanvas = document.createElement('canvas');
            maskCanvas.width = canvas.width; maskCanvas.height = canvas.height;
            const c = maskCanvas.getContext('2d'); c.fillStyle = '#fff'; polygon(c, lens.inner);
            const rgba = c.getImageData(0, 0, canvas.width, canvas.height).data;
            return [{ score: .99, mask: Uint8Array.from({ length: canvas.width * canvas.height }, (_, p) => Number(rgba[p * 4 + 3] > 127)) }];
          });
          const geometry = { ...original, lenses, bridge, opticalPupilY: bridge.y, lensSpan,
            frontWidth: canvas.width, perspective: strength ? 'estimated-projective' : 'unchanged' };
          const refined = OpticalTest.refineOpticalGeometry(canvas, geometry,
            { width: canvas.width, height: canvas.height, candidates, engine: 'controlled-regression-mask' });
          if (!refined) throw new Error(`${input.file}/${strength}: rejected confident optical contours`);
          let maxAngleError = 0, maxInnerDisplacement = 0;
          for (let side = 0; side < 2; side++) {
            const before = lenses[side], after = refined.geometry.lenses[side];
            for (let i = 0; i < before.outer.length; i++) {
              const a = before.inner[i], b = after.inner[i];
              maxInnerDisplacement = Math.max(maxInnerDisplacement, Math.hypot(a.x-b.x,a.y-b.y));
              const dx = a.x - before.center.x, dy = a.y - before.center.y;
              const ux = b.x - after.center.x, uy = b.y - after.center.y;
              maxAngleError = Math.max(maxAngleError,
                Math.abs(Math.atan2(dx * uy - dy * ux, dx * ux + dy * uy)));
            }
          }
          const finalCenters = refined.geometry.lenses.map(boundsCenter);
          const expectedSpan = Math.hypot(finalCenters[1].x - finalCenters[0].x, finalCenters[1].y - finalCenters[0].y);
          const expectedBridge = { x: (finalCenters[0].x + finalCenters[1].x) / 2, y: (finalCenters[0].y + finalCenters[1].y) / 2 };
          rows.push({ file: input.file.split('/').pop(), strength, maxAngleError, maxInnerDisplacement,
            anchorError: Math.max(Math.abs(expectedSpan - refined.geometry.lensSpan),
              Math.hypot(expectedBridge.x - refined.geometry.bridge.x, expectedBridge.y - refined.geometry.bridge.y),
              Math.abs(expectedBridge.y - refined.geometry.opticalPupilY)),
            anchorChange: Math.abs(expectedSpan - lensSpan) });
        }
      }
      return rows;
    }, inputs);
    for (const row of rows) {
      assert(row.maxAngleError < 1e-9, `${row.file}/${row.strength}: neural refinement rotated warped contour rays`);
      assert(row.anchorError < 1e-9, `${row.file}/${row.strength}: optical anchors do not match final contour bounds`);
    }
    assert(rows.some(row => row.maxInnerDisplacement > .1), 'Regression must exercise learned optical boundary changes');
    assert(rows.every(row => row.anchorChange < 1e-9), 'Interior segmentation must not move measured exterior fit anchors');
    console.table(rows);
    console.log('PASS: 15 real-contour cases refine optical openings along projective rays and retain source fit anchors');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
