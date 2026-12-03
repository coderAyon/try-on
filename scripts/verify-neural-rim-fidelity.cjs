const assert = require('node:assert/strict');
const fs = require('node:fs');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

// SAM labels optical interiors, while the photographed exterior remains the
// frame's design. A thick brow or asymmetric cat-eye tip is not a mask error.
(async () => {
  const browser = await puppeteer.launch({ headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: buildSync({ entryPoints: ['scripts/neural-preview-entry.ts'],
      bundle: true, write: false, format: 'iife', globalName: 'OpticalTest' }).outputFiles[0].text });
    const rows = await page.evaluate(() => {
      const rows = [];
      const polygon = (ctx, points) => {
        ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
        ctx.closePath(); ctx.fill();
      };
      for (const style of ['browline', 'cat-eye', 'thin-metal']) for (const projective of [-.3, 0, .3]) {
        const width = 640, height = 320, span = 280;
        const warp = p => {
          const x = p.x - 320, y = p.y - 160, d = 1 + projective * x / span;
          return { x: 320 + x / d, y: 160 + y / d };
        };
        const lenses = [180, 460].map((x, side) => {
          const center = { x, y: 160 };
          const outer = [], inner = [];
          for (let i = 0; i < 128; i++) {
            const a = i * Math.PI * 2 / 128, c = Math.cos(a), s = Math.sin(a);
            const corner = style === 'cat-eye' && s < 0 && c * (side ? 1 : -1) > 0 ? 18 * (-s) : 0;
            const brow = style === 'thin-metal' ? 3 : s < 0 ? 20 : 4;
            outer.push(warp({ x: center.x + c * (99 + corner), y: center.y + s * (78 + corner) }));
            inner.push(warp({ x: center.x + c * (99 + corner - brow), y: center.y + s * (78 + corner - brow) }));
          }
          return { center: warp(center), outer, inner, color: [34, 44, 48], opacity: .8 };
        });
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        const context = canvas.getContext('2d');
        context.fillStyle = '#73562c'; lenses.forEach(l => polygon(context, l.outer));
        context.fillStyle = '#25363d'; lenses.forEach(l => polygon(context, l.inner));
        const candidates = lenses.map(lens => {
          const maskCanvas = document.createElement('canvas'); maskCanvas.width = width; maskCanvas.height = height;
          const c = maskCanvas.getContext('2d'); c.fillStyle = '#fff'; polygon(c, lens.inner);
          const rgba = c.getImageData(0, 0, width, height).data;
          return [{ score: .99, mask: Uint8Array.from({ length: width * height }, (_, p) => Number(rgba[p * 4 + 3] > 127)) }];
        });
        const geometry = { bridge: { x: 320, y: 160 }, opticalPupilY: 160, lensSpan: span,
          frontWidth: width, lenses, perspective: projective ? 'estimated-projective' : 'unchanged' };
        const refined = OpticalTest.refineOpticalGeometry(canvas, geometry,
          { width, height, candidates, engine: 'perfect-interior-test-mask' });
        if (!refined) throw new Error(`${style}/${projective}: confident optical masks rejected`);
        let maxExteriorDisplacement = 0, removedBrowPixels = 0;
        const before = context.getImageData(0, 0, width, height).data;
        const after = refined.canvas.getContext('2d').getImageData(0, 0, width, height).data;
        for (let side = 0; side < 2; side++) for (let i = 0; i < lenses[side].outer.length; i++) {
          const a = lenses[side].outer[i], b = refined.geometry.lenses[side].outer[i];
          maxExteriorDisplacement = Math.max(maxExteriorDisplacement, Math.hypot(a.x - b.x, a.y - b.y));
        }
        // Source rim color is unique, so this counts actual opaque design pixels
        // removed from the output rather than testing only contour metadata.
        for (let p = 0; p < width * height; p++) if (before[p * 4] === 115 && before[p * 4 + 3] === 255 && after[p * 4 + 3] < 127) removedBrowPixels++;
        rows.push({ style, projective, maxExteriorDisplacement, removedBrowPixels,
          source: projective === 0 ? canvas.toDataURL() : null,
          refined: projective === 0 ? refined.canvas.toDataURL() : null });
      }
      return rows;
    });
    fs.mkdirSync('scratch/neural-rim-fidelity', { recursive: true });
    const metrics = rows.map(({ source, refined, ...row }) => row);
    fs.writeFileSync('scratch/neural-rim-fidelity/metrics.json', JSON.stringify(metrics, null, 2));
    console.table(metrics);
    for (const row of rows) {
      assert(row.maxExteriorDisplacement < 1e-9, `${row.style}/${row.projective}: neural interior erased the photographed rim contour`);
      assert(row.removedBrowPixels < 100, `${row.style}/${row.projective}: source rim pixels were cut away`);
    }
    await page.setViewport({ width: 1320, height: 1000 });
    await page.setContent('<body style="font:18px Arial;background:#edf1f4;color:#18232c;padding:16px"><h2>Photographed exterior → AI optical refinement</h2><p>Interior masks retain each distinct rim silhouette and source pixels.</p><main></main></body>');
    await page.evaluate(async rows => {
      for (const row of rows.filter(r => r.source)) {
        const section = document.createElement('section');
        const title = document.createElement('p'); title.textContent = row.style; section.append(title);
        const images = document.createElement('div'); images.style.cssText = 'display:flex;gap:20px'; section.append(images);
        for (const url of [row.source, row.refined]) {
          const img = new Image(); img.src = url; await img.decode(); img.style.cssText = 'width:600px;height:300px;object-fit:contain;background:#fff'; images.append(img);
        }
        document.querySelector('main').append(section);
      }
    }, rows);
    await page.screenshot({ path: 'scratch/neural-rim-fidelity/comparison.png', fullPage: true });
    console.log('PASS: 9 asymmetric-rim/projective cases retain the original silhouette and source rim pixels');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
