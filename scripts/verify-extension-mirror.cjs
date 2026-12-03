const puppeteer = require('puppeteer');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const root = process.cwd();
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<html><body>Local extension test</body></html>');
    }
    if (req.url === '/slow-frame.png') {
      res.setHeader('Content-Type', 'image/png');
      return setTimeout(() => fs.createReadStream(path.join(root, 'public/models/reference-frames/aviator.png')).pipe(res), 300);
    }
    const file = path.join(root, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', file.endsWith('.png') ? 'image/png' : 'image/jpeg');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true, pipe: true, enableExtensions: [path.join(root, 'extension')],
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
    });
    const target = await browser.waitForTarget(t => t.type() === 'service_worker');
    const worker = await target.worker();
    const id = new URL(target.url()).host;
    const page = await browser.newPage();
    page.on('console',msg=>{if(msg.type()==='error')console.error('Browser:',msg.text());});
    page.on('pageerror',error=>console.error('Page:',error.message));
    const base = `http://127.0.0.1:${server.address().port}`;
    await page.goto(base);
    await worker.evaluate(async base => {
      const tab = (await chrome.tabs.query({})).find(tab => tab.url === base + '/');
      const deadline = Date.now() + 10000;
      while (true) {
        try {
          if ((await chrome.tabs.sendMessage(tab.id, { type: 'LUMEN_READY' }))?.ready) break;
        } catch (error) {
          if (Date.now() > deadline) throw error;
        }
        if (Date.now() > deadline) throw new Error('Content script never became ready');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      await chrome.tabs.sendMessage(tab.id, {
        type: 'SHOW_INPAGE_MIRROR',
        payload: { frame: base + '/scripts/fixtures/rayban-2140-quarter.jpg', title: 'Camera startup regression' },
      });
    }, base);
    await page.waitForFunction(() => {
      const video = document.querySelector('#lumen-mirror-video');
      return video && video.readyState >= 2 && video.videoWidth > 0;
    }, { timeout: 20000 });
    const expectedVersion = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'), 'utf8')).version;
    const shownVersion = await page.$eval('.lumen-mirror-title', el => el.textContent);
    assert.ok(shownVersion.includes(expectedVersion), `Mirror header must show manifest version ${expectedVersion}, got ${shownVersion}`);
    await page.click('#lumen-btn-close');
    console.log(`PASS: extension v${expectedVersion} starts the browser camera and renders live video`);
    // Test the same cross-origin iframe + transferred MessagePort as the mirror.
    const result = await page.evaluate(async ({ id, base }) => {
      const image = new Image(); image.src = base + '/public/models_faces/female_oval.jpg'; await image.decode();
      const frame = document.createElement('iframe');
      frame.src = `chrome-extension://${id}/dist/tracker/index.html?validate3d=1`;
      frame.style.cssText = 'width:640px;height:480px;border:0';
      document.body.appendChild(frame);
      await new Promise(resolve => frame.onload = resolve);
      const channel = new MessageChannel();
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Tracker initialization timed out')), 25000);
        channel.port1.onmessage = async ({ data }) => {
          if (data.type === 'error') { clearTimeout(timer); reject(new Error(data.error)); }
          if (data.type === 'ready') {
            const bitmap = await createImageBitmap(image);
            channel.port1.postMessage({ type: 'frame', bitmap }, [bitmap]);
          }
          if (data.type === 'result') { clearTimeout(timer); resolve({ ...data.result, validation3d: data.validation3d }); }
        };
        frame.contentWindow.postMessage({ type: 'lumen-tracker-connect' }, `chrome-extension://${id}`, [channel.port2]);
      });
    }, { id, base });
    assert.ok(result?.detected, 'Local WASM tracker must detect a real face');
    assert.ok(result.eyeSpan > 0.05 && result.eyeSpan < 0.65, 'Must return actual eye separation');
    assert.ok(Number.isFinite(result.rollRad));
    assert.ok(result.validation3d?.visible, 'Bundled GLB must fit through the extension-owned 3D scene');
    assert.ok(result.validation3d.triangles > 1000, 'Must render actual eyewear and occlusion geometry');
    assert.ok(result.validation3d.quaternion.every(Number.isFinite));
    assert.ok(result.validation3d.scale > 0 && result.validation3d.position.every(Number.isFinite));
    assert.ok(worker);
    console.log('PASS: unpacked extension loads, cross-origin tracker connects, local WASM detects eyes', result);

    // Exercise the actual mirror with a deterministic video stream, without
    // opening the user's webcam or depending on lighting at test time.
    const bundle = require('esbuild').buildSync({
      entryPoints: [path.join(root, 'extension/src/content/inPageMirror.ts')],
      bundle: true, write: false, format: 'iife', globalName: 'MirrorTest',
    }).outputFiles[0].text;
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async ({ id, base }) => {
      window.chrome.runtime = { id, getURL: p => `chrome-extension://${id}/${p}` };
      const face = new Image(); face.src = base + '/public/models_faces/female_oval.jpg'; await face.decode();
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(face, 0, 0, 640, 480);
      const stream = canvas.captureStream(15);
      const draw = setInterval(() => { ctx.drawImage(face, 0, 0, 640, 480); }, 65);
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => stream });
      window.mirrorStream = { canvas, draw, stream };
      await MirrorTest.inPageMirror.open({ frame: base + '/public/models/reference-frames/aviator.png' });
    }, { id, base });
    await page.waitForFunction(() => MirrorTest.inPageMirror.landmarks.validation3d?.visible && !MirrorTest.inPageMirror.frameStatus, { timeout: 85000 });
    await page.evaluate(() => {
      // Reproduce host-page iframe backgrounds; final camera must remain visible.
      document.querySelector('#lumen-mirror-3d-iframe').style.setProperty('background','white','important');
    });
    await page.waitForFunction(() => !!MirrorTest.inPageMirror.landmarks.overlayBitmap);
    const fit = await page.evaluate(() => {
      const m = MirrorTest.inPageMirror;
      return { x: m.smoothX, y: m.smoothY, width: m.smoothWidth, geom: m.frameGeom };
    });
    assert.ok(fit.geom && fit.width > 50 && fit.width < 640);
    assert.ok(fit.x > 150 && fit.x < 500);
    await page.evaluate(async base => {
      const m=MirrorTest.inPageMirror;
      const received=m.landmarks.lastReceived;
      const pending=m.loadAndProcessFrame(base + '/scripts/fixtures/rayban-2140-quarter.jpg');
      await new Promise(resolve=>setTimeout(resolve,2000));
      if(m.landmarks.lastReceived<=received)throw new Error('Face tracking stalled during local AI');
      await pending;
    }, base);
    await page.waitForFunction(() => MirrorTest.inPageMirror.landmarks.validation3d?.visible);
    const transparency = await page.evaluate(async () => {
      const url = await MirrorTest.inPageMirror.landmarks.requestSnapshot();
      const img = new Image(); img.src = url; await img.decode();
      const c = document.createElement('canvas'); c.width=img.width;c.height=img.height;
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
      const d=ctx.getImageData(0,0,c.width,c.height).data;
      let opaque=0;for(let i=3;i<d.length;i+=4) if(d[i]>0) opaque++;
      return { cornerAlpha:d[3], coverage:opaque/(c.width*c.height) };
    });
    assert.equal(transparency.cornerAlpha,0,'WebGL overlay must not hide the camera background');
    assert(transparency.coverage>.001 && transparency.coverage<.35,'Only the frame should cover the video');
    const metrics = await page.evaluate(() => MirrorTest.inPageMirror.landmarks.validation3d);
    assert.match(metrics.processing,/^refined:(sam2\.1-hiera-tiny|slimsam-q8-fallback)(:estimated-anchors)?$/,'Actual extension must execute a packaged local segmentation model');
    const fitDiagnostics=await page.$eval('#lumen-face-badge',badge=>badge.title);
    assert.match(fitDiagnostics,/frame prep: refined:(sam2\.1-hiera-tiny|slimsam-q8-fallback)(:estimated-anchors)?/i,'Fit badge must expose the actual AI engine used');
    const estimatedAnchorResult=await page.evaluate(async()=>{
      const m=MirrorTest.inPageMirror;
      return m.landmarks.setImageModel(m.cutoutCanvas,{...m.frameGeom,lenses:undefined},'estimated-anchor-regression');
    });
    assert.equal(estimatedAnchorResult.success,true,'AI preparation must remain usable when source contour detection found no lens anchors');
    assert.match(estimatedAnchorResult.processing,/^(refined|mask-rejected):(sam2\.1-hiera-tiny|slimsam-q8-fallback):estimated-anchors$/,'AI must execute and report whether fallback estimated prompts passed optical geometry gates');
    const cached = await page.evaluate(async base => {
      const start=performance.now();
      await MirrorTest.inPageMirror.loadAndProcessFrame(base+'/scripts/fixtures/rayban-2140-quarter.jpg');
      return performance.now()-start;
    },base);
    assert(cached<3000,`Repeated product must reuse segmentation: ${cached}ms`);
    console.log('PASS: local AI and cached product reuse',Math.round(cached),'ms');
    console.log('Controlled-image 3D metrics (not physical webcam FPS):', metrics);
    fs.mkdirSync(path.join(root, 'scratch'), { recursive: true });
    await (await page.$('#lumen-viewport-area')).screenshot({ path: path.join(root, 'scratch/mirror-universal-fit.png') });
    await page.evaluate(() => {
      const { canvas } = window.mirrorStream;
      const ctx = canvas.getContext('2d');
      clearInterval(window.mirrorStream.draw);
      ctx.fillStyle = 'black'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      window.mirrorStream.draw = setInterval(() => ctx.fillRect(0, 0, canvas.width, canvas.height), 65);
    });
    await page.waitForFunction(() => !MirrorTest.inPageMirror.hasFittedOnce, { timeout: 5000 });
    await page.evaluate(async base => {
      const m = MirrorTest.inPageMirror;
      const oldFrame = m.loadAndProcessFrame(base + '/slow-frame.png');
      const newest = document.createElement('canvas'); newest.width = 240; newest.height = 80;
      const c = newest.getContext('2d'); c.fillStyle = '#333';
      c.fillRect(10, 10, 90, 60); c.fillRect(140, 10, 90, 60); c.fillRect(100, 15, 40, 10);
      await m.loadAndProcessFrame(newest.toDataURL());
      const selected = m.cutoutCanvas;
      await oldFrame;
      if (selected !== m.cutoutCanvas) throw new Error('An older image replaced the selected frame');
      m.adjustScale(0.4); m.userOffsetX = 80;
      await m.open({ frame: newest.toDataURL() });
      if (m.userScale !== 1 || m.userOffsetX !== 0) throw new Error('Frame switching kept previous calibration');
    }, base);
    const cleanup = await page.evaluate(() => {
      const m = MirrorTest.inPageMirror;
      const image = document.createElement('canvas'); image.width = 400; image.height = 220;
      const c = image.getContext('2d');
      c.fillStyle = '#222'; c.fillRect(40, 20, 130, 70); c.fillRect(230, 20, 130, 70); c.fillRect(160, 25, 80, 10);
      c.fillStyle = '#ddd'; c.fillRect(40, 140, 130, 50); c.fillRect(230, 140, 130, 50);
      const cutout = m.removeBackground(image);
      const geom = m.analyzeEyewearGeometry(cutout);
      m.close(); clearInterval(window.mirrorStream.draw);
      return { height: cutout.height, width: cutout.width, bridgeX: geom.bridge.x, lensSpan: geom.lensSpan };
    });
    assert.ok(cleanup.height < 100, 'Detached tabletop reflection must be removed');
    assert.ok(Math.abs(cleanup.bridgeX - cleanup.width / 2) < 3, 'Symmetric lenses must have a centred optical anchor');
    assert.ok(cleanup.lensSpan > 150, 'Lens centres must span the two lenses');
    console.log('PASS: eye fitting, face loss, image-load race, calibration reset, reflection cleanup, optical centring', fit, cleanup);
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
