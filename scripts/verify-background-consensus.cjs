const assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const {buildSync}=require('esbuild');
(async()=>{
  const browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage();
    await page.addScriptTag({content:buildSync({entryPoints:['extension/src/utils/productCutout.ts'],bundle:true,write:false,format:'iife',globalName:'Cutout'}).outputFiles[0].text});
    const results=await page.evaluate(()=>{
      const results=[];
      for(const color of ['#eac1c2','#ffffff','#b7d1e1'])for(const corner of [false,true])for(const edgeArm of [false,true]){
        const c=document.createElement('canvas');c.width=400;c.height=260;const ctx=c.getContext('2d');
        ctx.fillStyle=color;ctx.fillRect(0,0,400,260);
        if(corner){ctx.fillStyle='#202025';for(const [x,y] of [[0,0],[388,0],[0,248],[388,248]])ctx.fillRect(x,y,12,12);}
        ctx.strokeStyle='#202025';ctx.lineWidth=12;ctx.fillStyle='#654450';
        for(const x of [30,220]){ctx.beginPath();ctx.roundRect(x,90,150,90,16);ctx.fill();ctx.stroke();}
        ctx.fillStyle='#202025';ctx.fillRect(175,100,50,12);
        if(edgeArm)ctx.fillRect(0,105,35,9);
        const out=Cutout.productCutout(c);const p=out.getContext('2d').getImageData(0,0,out.width,out.height).data;
        let retainedRim=0,retainedLens=0,retainedBackground=0;
        for(let i=0;i<p.length;i+=4)if(p[i+3]>200){
          if(Math.abs(p[i]-32)<3&&Math.abs(p[i+1]-32)<3)retainedRim++;
          if(Math.abs(p[i]-101)<3&&Math.abs(p[i+1]-68)<3)retainedLens++;
          const rgb=color.match(/\w\w/g).map(v=>parseInt(v,16));
          if(rgb.every((v,k)=>Math.abs(p[i+k]-v)<3))retainedBackground++;
        }
        results.push({color,corner,edgeArm,retainedRim,retainedLens,retainedBackground});
      }
      return results;
    });
    for(const r of results){assert(r.retainedRim>8500,JSON.stringify(r));assert(r.retainedLens>19000,JSON.stringify(r));assert(r.retainedBackground<100,JSON.stringify(r));}
    console.log(`PASS ${results.length} backgrounds/contaminated-corner/edge-touching-frame cases retain rims and lenses`);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
