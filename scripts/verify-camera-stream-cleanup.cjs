const assert = require('node:assert/strict');
const http = require('node:http');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

(async () => {
  const server = http.createServer((_req, res) => res.end('<html><body></body></html>'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const bundle = buildSync({
      entryPoints: ['extension/src/content/inPageMirror.ts'],
      bundle: true,
      write: false,
      format: 'iife',
      globalName: 'MirrorTest',
    }).outputFiles[0].text;
    await page.addScriptTag({ content: bundle });
    const result = await page.evaluate(async () => {
      const mirror = MirrorTest.inPageMirror;
      Object.defineProperty(window, 'chrome', {
        value: { runtime: { id: 'test', getURL: path => `chrome-extension://test/${path}` } },
      });
      mirror.landmarks.start = () => {};
      mirror.loadAndProcessFrame = async () => {};

      const canvas = document.createElement('canvas');
      const stream = canvas.captureStream(1);
      const track = stream.getVideoTracks()[0];
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => stream,
      });
      HTMLVideoElement.prototype.play = function () {
        if (this.id === 'lumen-mirror-video') return Promise.reject(new Error('simulated playback setup failure'));
        return Promise.resolve();
      };
      let trackStateWhenFallbackStarted;
      mirror.landmarks.startCamera = async () => {
        trackStateWhenFallbackStarted = track.readyState;
        throw Object.assign(new Error('simulated fallback denial'), { name: 'NotAllowedError' });
      };

      await mirror.open({ frame: 'test' });
      await new Promise(resolve => setTimeout(resolve, 80));
      return {
        trackStateWhenFallbackStarted,
        trackStateAfterFailure: track.readyState,
      };
    });
    console.log(result);
    assert.equal(result.trackStateWhenFallbackStarted, 'ended', 'Page camera track must be stopped before fallback opens another camera');
    assert.equal(result.trackStateAfterFailure, 'ended');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
