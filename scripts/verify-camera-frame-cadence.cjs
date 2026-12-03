const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const puppeteer = require('puppeteer');

(async () => {
  const browser = await puppeteer.launch({headless:true,
    executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page=await browser.newPage(); await page.setContent('<body></body>');
    await page.addScriptTag({content:buildSync({entryPoints:['extension/src/content/landmarkTracker.ts'],
      bundle:true,write:false,format:'iife',globalName:'Cadence'}).outputFiles[0].text});
    const result=await page.evaluate(async()=>{
      let now=1000, sent=0, closed=0;
      Object.defineProperty(performance,'now',{value:()=>now});
      window.createImageBitmap=async()=>({close:()=>closed++});
      const tracker=new Cadence.LandmarkTracker();
      const video={readyState:2,currentTime:0};
      tracker.ready=true;
      tracker.port={postMessage:()=>sent++};
      // Replay a 30 FPS camera at 60 presentation ticks. Simulate a completed
      // inference before the next tick; repeated presentation ticks must not
      // send the same decoded camera frame twice.
      for(let tick=0;tick<120;tick++){
        now=1000+tick*1000/60; video.currentTime=Math.floor(tick/2)/30;
        tracker.busy=false; tracker.track(video); await Promise.resolve();
      }
      const normal=sent;
      sent=0; tracker.lastVideoTime=-1;
      for(let tick=0;tick<120;tick++){
        now=4000+tick*1000/60;video.currentTime=Math.floor(tick/2)/30;
        // A slower detector owns the frame until its result returns.
        if(tick%4===0)tracker.busy=false;
        tracker.track(video);await Promise.resolve();
      }
      return {normal,backpressure:sent,closed};
    });
    console.log(result);
    assert.equal(result.normal,60,'A 30 FPS camera must not be capped by a 75 ms tracking throttle');
    assert.equal(result.backpressure,30,'Busy inference must keep one frame in flight');
    console.log('PASS camera cadence: decoded frames, no duplicates, no artificial delay, bounded in-flight work');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
