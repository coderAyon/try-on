const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { buildSync } = require('esbuild');
const puppeteer = require('puppeteer');

// Exercise the production iframe renderer and MessagePort startup ordering.
// The input circle is a pixel-space oracle independent of the reconstruction.
(async () => {
  const bundle = buildSync({ stdin: { contents: `
    export { TrackerScene } from './extension/src/tracker/trackerScene';
    export { LandmarkTracker } from './extension/src/content/landmarkTracker';
    export * as THREE from 'three';`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, format: 'iife', globalName: 'AspectTest' }).outputFiles[0].text;
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html');
    if (request.url.endsWith('face-triangles.json')) {
      response.setHeader('Content-Type', 'application/json'); response.end('[]');
    } else if (request.url === '/receiver') {
      response.end(`<script>window.messages=[];addEventListener('message', e=>{
        if(e.data.type==='lumen-tracker-connect'){window.port=e.ports[0];
          port.onmessage=e=>messages.push(e.data);}
      });</script>`);
    } else response.end('<body style="margin:0"></body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 920, height: 360, deviceScaleFactor: 1 });
    await page.goto(origin); await page.addScriptTag({ content: bundle });
    await page.evaluate(async () => {
      window.scene = await AspectTest.TrackerScene.create();
      const T = AspectTest.THREE;
      window.disc = new T.Mesh(new T.CircleGeometry(45, 128), new T.MeshBasicMaterial({ color: '#ff3366' }));
      disc.position.z = 100; scene.scene.scene.add(disc);
      window.measure = (width, height) => {
        scene.render();
        const c = document.createElement('canvas'); c.width = width; c.height = height;
        const ctx = c.getContext('2d'); ctx.drawImage(scene.canvas, 0, 0, width, height);
        const pixels = ctx.getImageData(0, 0, width, height).data;
        let x0 = width, y0 = height, x1 = -1, y1 = -1;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (pixels[(y * width + x) * 4 + 3] > 128) {
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
          }
        }
        return { ratio: (x1 - x0 + 1) / (y1 - y0 + 1), center: [(x0+x1)/2,(y0+y1)/2],
          backing: [scene.canvas.width, scene.canvas.height], picture: c.toDataURL() };
      };
      // Old path: viewport dimensions stretched into the source-video canvas.
      window.before = measure(640, 480);
      // No metadata message yet: actual capture establishes the aspect itself.
      scene.update(undefined, 640, 480, performance.now());
      window.after = measure(640, 480);
    });
    const baseline = await page.evaluate(() => ({ before, after }));
    assert(Math.abs(baseline.before.ratio - 1) > .35, 'Must reproduce the old nonuniform projection');
    assert(Math.abs(baseline.after.ratio - 1) < .025, 'Capture must establish camera aspect without metadata');
    let cases = 0;
    for (const [width, height] of [[640,480],[1280,720],[480,640],[1000,1000],[960,540]]) {
      for (const dpr of [1, 1.25, 2]) {
        await page.evaluate(({width,height,dpr}) => scene.resize(width,height,dpr), {width,height,dpr});
        for (const [vw,vh] of [[520,255],[780,373],[330,480]]) {
          await page.setViewport({width:vw,height:vh,deviceScaleFactor:dpr});
          const result = await page.evaluate(({width,height}) => {
            window.dispatchEvent(new Event('resize'));
            scene.update(undefined,width,height,performance.now());
            return measure(width,height);
          }, {width,height});
          assert(Math.abs(result.ratio-1)<.025, JSON.stringify({width,height,dpr,vw,vh,...result,picture:undefined}));
          assert(Math.abs(result.center[0]-width/2)<1 && Math.abs(result.center[1]-height/2)<1, 'Optical center moved with viewport');
          cases++;
        }
      }
    }
    // Tracking may be downsampled; presentation resolution stays full-sized.
    await page.evaluate(() => { scene.resize(1280,720,1); scene.update(undefined,640,360,performance.now()); });
    assert.deepEqual(await page.evaluate(() => [scene.canvas.width,scene.canvas.height]), [1280,720]);
    await page.evaluate(() => { scene.update(undefined,480,640,performance.now()); });
    assert.deepEqual(await page.evaluate(() => [scene.canvas.width,scene.canvas.height]), [480,640]);
    await page.evaluate(() => scene.dispose());

    // Metadata first, initialization second: use the real message-channel code.
    await page.evaluate(origin => {
      window.chrome = { runtime: {getURL: () => origin + '/receiver'} };
      window.tracker = new AspectTest.LandmarkTracker();
      tracker.resize(1280,720,1.25); tracker.start();
    }, origin);
    await page.waitForFunction(() => document.querySelector('iframe')?.contentWindow.port);
    await page.evaluate(() => document.querySelector('iframe').contentWindow.port.postMessage({type:'ready'}));
    await page.waitForFunction(() => document.querySelector('iframe').contentWindow.messages.some(m=>m.type==='resize'));
    assert.deepEqual(await page.evaluate(() => document.querySelector('iframe').contentWindow.messages[0]),
      { type: 'resize', width:1280,height:720,pixelRatio:1.25 });
    await page.evaluate(() => tracker.resize(640,480,1));
    await page.waitForFunction(() => document.querySelector('iframe').contentWindow.messages.some(m=>m.type==='resize'&&m.width===640));
    await page.evaluate(() => tracker.close());
    fs.mkdirSync('scratch/render-aspect', {recursive:true});
    fs.writeFileSync('scratch/render-aspect/before.png', Buffer.from(baseline.before.picture.split(',')[1],'base64'));
    fs.writeFileSync('scratch/render-aspect/after.png', Buffer.from(baseline.after.picture.split(',')[1],'base64'));
    console.log(`PASS ${cases} real WebGL render/resize combinations, late startup metadata, capture resize, downsampling. Old width/height=${baseline.before.ratio.toFixed(3)}, fixed=${baseline.after.ratio.toFixed(3)}.`);
  } finally { await browser.close(); await new Promise(resolve=>server.close(resolve)); }
})().catch(error=>{console.error(error);process.exitCode=1;});
