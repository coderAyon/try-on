const assert = require('node:assert/strict');
const http = require('node:http');
const { build } = require('esbuild');
const puppeteer = require('puppeteer');

(async () => {
  // Exercise the production session through its actual MessagePort. Only the
  // detector/renderer and browser permission/play promises are substituted.
  const bundle = await build({ entryPoints: ['extension/src/tracker/main.ts'], bundle: true,
    write: false, format: 'iife', plugins: [{ name: 'session-dependencies', setup(b) {
      b.onResolve({filter: /faceDetector$|trackerScene$|localOpticalProcessor$/}, args => ({path: args.path, namespace: 'session'}));
      b.onLoad({filter: /.*/, namespace: 'session'}, args => ({loader: 'js', contents:
        args.path.endsWith('faceDetector') ? 'export async function createFaceDetector(){return {detectForVideo(){return {faceLandmarks:[]}},close(){}}}' :
        args.path.endsWith('trackerScene') ? 'export class TrackerScene{static async create(){return new TrackerScene()} update(){} render(){} dispose(){}}' :
        'export class LocalOpticalProcessor{dispose(){} cancel(){}}'}));
    }}] });
  const server = http.createServer((_q, r) => r.end('<body></body>'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await puppeteer.launch({headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    const rows = [];
    for (const stage of ['permission', 'play']) for (const outcome of ['resolve', 'reject']) {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.evaluate(({stage}) => {
        window.requests = []; window.plays = []; window.messages = []; window.scheduled = new Set();
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: () => new Promise((resolve, reject) => {
          const request = {reject, stream:null, resolve:() => {
            const canvas = document.createElement('canvas');canvas.width = 640;canvas.height = 480;
            request.stream = canvas.captureStream(30);resolve(request.stream);
          }};
          requests.push(request);
          if (stage === 'play') request.resolve();
        })});
        HTMLVideoElement.prototype.play = function () {
          return stage === 'play' ? new Promise((resolve,reject) => plays.push({resolve,reject,video:this})) : Promise.resolve();
        };
        HTMLVideoElement.prototype.requestVideoFrameCallback = function () { const id = scheduled.size + 1;scheduled.add(id);return id; };
        HTMLVideoElement.prototype.cancelVideoFrameCallback = function (id) {scheduled.delete(id);};
      }, {stage});
      await page.addScriptTag({content: bundle.outputFiles[0].text});
      await page.evaluate(() => {
        window.channel = new MessageChannel();channel.port1.onmessage = ({data}) => messages.push(data);
        window.postMessage({type:'lumen-tracker-connect'}, '*', [channel.port2]);
      });
      await page.waitForFunction(() => messages.some(m => m.type === 'ready'));
      await page.evaluate(() => channel.port1.postMessage({type:'camera_start'}));
      await page.waitForFunction(stage => stage === 'permission' ? requests.length === 1 : plays.length === 1, {}, stage);
      await page.evaluate(() => channel.port1.postMessage({type:'camera_stop'}));
      // Start a new session before the old browser operation settles. A stale
      // success must not replace it; a stale error must not tear it down.
      await page.evaluate(() => channel.port1.postMessage({type:'camera_start'}));
      await page.waitForFunction(stage => stage === 'permission' ? requests.length === 2 : plays.length === 2, {}, stage);
      if (stage === 'play') assert.equal(await page.evaluate(() => requests[0].stream.getVideoTracks()[0].readyState),
        'ended', 'Stop must release a pending playback stream without waiting for its play promise');
      await page.evaluate(({stage}) => (stage === 'permission' ? requests[1] : plays[1]).resolve(), {stage});
      await page.waitForFunction(() => messages.filter(m => m.type === 'camera_started').length === 1);
      await page.evaluate(({stage,outcome}) => {
        const operation = stage === 'permission' ? requests[0] : plays[0];
        if (outcome === 'resolve') operation.resolve();
        else operation.reject(new DOMException('Old pending operation failed', 'NotAllowedError'));
      }, {stage,outcome});
      // Let the old promise and any queued MessagePort reports finish.
      await new Promise(resolve => setTimeout(resolve, 150));
      const row = await page.evaluate(() => ({
        starts:messages.filter(m=>m.type==='camera_started').length,
        errors:messages.filter(m=>m.type==='camera_error').length,
        oldTrack:requests[0].stream?.getVideoTracks()[0].readyState ?? 'not-created',
        newTrack:requests[1].stream.getVideoTracks()[0].readyState,
        videos:document.querySelectorAll('video').length,
        scheduled:scheduled.size,
      }));
      rows.push({stage,outcome,...row});
      if (stage === 'permission' && outcome === 'reject') {
        assert.equal(row.oldTrack, 'not-created', 'Rejected permission must not produce a stream');
      } else assert.equal(row.oldTrack, 'ended', `${stage}/${outcome}: stale pending camera track leaked`);
      assert.equal(row.newTrack, 'live', `${stage}/${outcome}: stale operation stopped the new camera`);
      assert.equal(row.starts, 1, `${stage}/${outcome}: stale startup committed after stop`);
      assert.equal(row.errors, 0, `${stage}/${outcome}: stale error reached the new session`);
      assert.equal(row.videos, 1, `${stage}/${outcome}: pending video was not removed`);
      assert.equal(row.scheduled, 1, `${stage}/${outcome}: unexpected frame callbacks`);
      await page.evaluate(() => channel.port1.postMessage({type:'camera_stop'}));
      await page.waitForFunction(() => scheduled.size === 0);
      assert.equal(await page.evaluate(() => requests[1].stream.getVideoTracks()[0].readyState), 'ended');
      await page.close();
    }
    console.table(rows);
    console.log('PASS camera lifecycle: stale permission/play success and failure preserve the new session; tracks and callbacks released');
  } finally { await browser?.close();await new Promise(resolve => server.close(resolve)); }
})().catch(error => {console.error(error);process.exitCode=1;});
