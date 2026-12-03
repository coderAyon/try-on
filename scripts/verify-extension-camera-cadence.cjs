const assert=require('node:assert/strict');
const http=require('node:http');
const {build}=require('esbuild');
const puppeteer=require('puppeteer');

(async()=>{
  // Keep the real camera session/start/stop loop. Substitute only costly
  // detector/render dependencies so scheduling can be measured independently.
  const bundle=await build({entryPoints:['extension/src/tracker/main.ts'],bundle:true,write:false,format:'iife',
    plugins:[{name:'cadence-dependencies',setup(b){
      b.onResolve({filter:/faceDetector$|trackerScene$|localOpticalProcessor$/},args=>({path:args.path,namespace:'cadence'}));
      b.onLoad({filter:/.*/,namespace:'cadence'},args=>({contents:args.path.endsWith('faceDetector')
        ? `export async function createFaceDetector(){return {detectForVideo(v,t){window.samples.push(t);return {faceLandmarks:[]};},close(){}}}`
        :args.path.endsWith('trackerScene')
        ? `export class TrackerScene{static async create(){return new TrackerScene()} update(){} render(){} dispose(){} }`
        :`export class LocalOpticalProcessor{dispose(){} cancel(){}}`,loader:'js'}));
    }}]});
  const server=http.createServer((_q,r)=>r.end('<body></body>'));await new Promise(r=>server.listen(0,'127.0.0.1',r));
  let browser;
  try{
    browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    const page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.evaluate(()=>{
      window.samples=[];window.c=document.createElement('canvas');c.width=640;c.height=480;
      const ctx=c.getContext('2d');let count=0;
      window.paint=setInterval(()=>{ctx.fillStyle=`rgb(${count++%255},80,120)`;ctx.fillRect(0,0,640,480);},1000/30);
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>c.captureStream(30)});
    });
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.evaluate(async()=>{
      window.channel=new MessageChannel();window.reply=null;
      channel.port1.onmessage=({data})=>{if(data.type==='ready')channel.port1.postMessage({type:'camera_start'});};
      window.postMessage({type:'lumen-tracker-connect'},'*',[channel.port2]);
    });
    await page.waitForFunction(()=>samples.length>=22,{timeout:7000});
    const result=await page.evaluate(async()=>{
      channel.port1.postMessage({type:'camera_stop'});await new Promise(r=>setTimeout(r,100));
      const length=samples.length;await new Promise(r=>setTimeout(r,150));clearInterval(paint);
      const intervals=samples.slice(3).map((t,i)=>t-samples[i+2]).sort((a,b)=>a-b);
      return{count:length,afterStop:samples.length,medianMs:intervals[Math.floor(intervals.length/2)]};
    });
    console.log(result);assert(result.medianMs<60,'Extension-owned camera loop adds an artificial 75 ms pause');
    assert.equal(result.afterStop,result.count,'Camera stop must cancel scheduled tracking');
    console.log('PASS real extension camera session: new decoded frame cadence and stop cleanup');
  }finally{await browser?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
