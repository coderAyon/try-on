const assert = require('node:assert/strict');
const http = require('node:http');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

(async () => {
  const server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<html><body></body></html>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addScriptTag({ content: buildSync({
      entryPoints: ['extension/src/content/inPageMirror.ts'],
      bundle: true, write: false, format: 'iife', globalName: 'MirrorTest',
    }).outputFiles[0].text });
    const result = await page.evaluate(async () => {
      const mirror = MirrorTest.inPageMirror;
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      const c = canvas.getContext('2d'); c.fillStyle = '#234'; c.fillRect(0, 0, 640, 480);
      const timer = setInterval(() => c.fillRect(0, 0, 640, 480), 50);
      let calls = 0;
      const setCamera = fn => Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: fn });
      // A reloaded extension can invalidate getURL in the old shopping tab.
      mirror.landmarks.start = () => { throw new Error('Extension context invalidated.'); };
      mirror.loadAndProcessFrame = async () => { mirror.setStatus(null); };
      setCamera(async () => { calls++; return canvas.captureStream(15); });
      let openError = '';
      try { await mirror.open({ frame: 'test' }); } catch (e) { openError = String(e); }
      const deadline = Date.now() + 1000;
      while (!mirror.isRunning && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 25));
      }
      const startsDespiteTrackerError = !openError && calls === 1 && mirror.isRunning;
      mirror.close();

      mirror.landmarks.start = () => {};
      setCamera(async () => { throw new DOMException('Denied', 'NotAllowedError'); });
      await mirror.open({ frame: 'test' });
      await new Promise(resolve => setTimeout(resolve, 20));
      mirror.setStatus(null); // A late successful image must not erase the camera error.
      const status = document.querySelector('.lumen-status-text')?.textContent;
      const errorVisible = document.querySelector('#lumen-mirror-status')?.style.display !== 'none';
      mirror.close();

      let resolveCamera;
      const orphan=document.createElement('div');orphan.id='lumen-floating-mirror';
      const orphanVideo=document.createElement('video');const orphanStream=canvas.captureStream(15);
      orphanVideo.srcObject=orphanStream;orphan.append(orphanVideo);document.body.append(orphan);
      calls=0;
      setCamera(async()=>{calls++;if(calls===1)throw new DOMException('Device startup failed','NotReadableError');return canvas.captureStream(15);});
      await mirror.open({frame:'transient'});
      await mirror.startCamera();
      const recoveredTransient=mirror.isRunning&&calls===2;
      const orphanStopped=orphanStream.getTracks().every(track=>track.readyState==='ended');
      mirror.close();

      calls = 0;
      setCamera(() => { calls++; return new Promise(resolve => { resolveCamera = resolve; }); });
      await mirror.open({ frame: 'one' });
      await mirror.open({ frame: 'two' });
      const requests = calls;
      mirror.close();
      const lateStream = canvas.captureStream(15);
      resolveCamera(lateStream);
      await new Promise(resolve => setTimeout(resolve, 50));
      const lateStopped = lateStream.getTracks().every(track => track.readyState === 'ended');
      clearInterval(timer);
      return { orphanStopped, recoveredTransient, startsDespiteTrackerError, openError, status, errorVisible, requests, lateStopped, runningAfterClose: mirror.isRunning };
    });
    console.log(result);
    assert.ok(result.recoveredTransient,'Transient device startup failure must retry with basic video constraints');
    assert.ok(result.orphanStopped,'Replacing an old widget must release its camera stream');
    assert.ok(result.startsDespiteTrackerError, 'A failed face tracker must not prevent camera preview');
    assert.ok(result.errorVisible && /camera|permission/i.test(result.status), 'Camera error must remain visible after image loading');
    assert.equal(result.requests, 1, 'Rapid image clicks must share one permission request');
    assert.ok(result.lateStopped && !result.runningAfterClose, 'Closing during permission request must stop a late stream');
    const frameFailure = await page.evaluate(async () => {
      const mirror = MirrorTest.inPageMirror;
      mirror.loadAndProcessFrame = Object.getPrototypeOf(mirror).loadAndProcessFrame;
      let imageModelCalls = 0;
      mirror.landmarks.clearModel = () => {};
      mirror.landmarks.setImageModel = async () => { imageModelCalls++; return { success: false, error: 'synthetic WebGL initialization failure' }; };
      mirror.prepareFrame = () => {
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 120;
        return { canvas, geometry: { bridge: { x: 160, y: 50 }, opticalPupilY: 50, frontWidth: 320, lensSpan: 180 } };
      };
      const image = document.createElement('canvas'); image.width = 320; image.height = 120;
      const ctx = image.getContext('2d'); ctx.fillStyle = '#222'; ctx.fillRect(0, 0, 320, 120);
      let outcome = 'resolved';
      try { await mirror.loadAndProcessFrame(image.toDataURL()); }
      catch (error) { outcome = String(error.message || error); }
      return { outcome, imageModelCalls, frameGeom: mirror.frameGeom, frameRequest: mirror.frameRequest };
    });
    assert.equal(frameFailure.imageModelCalls, 1, `The transferred image must reach the 3D tracker (${JSON.stringify(frameFailure)})`);
    assert.match(frameFailure.outcome, /synthetic WebGL initialization failure/,
      `Image-model failures must retain their actionable tracker reason (${JSON.stringify(frameFailure)})`);
    console.log('PASS: tracker fallback, camera permissions, close-during-startup, and 3D error reporting');
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
