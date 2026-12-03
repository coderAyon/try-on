const assert=require('node:assert/strict');
const puppeteer=require('puppeteer');const {buildSync}=require('esbuild');
(async()=>{const browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});try{
 const page=await browser.newPage();await page.addScriptTag({content:buildSync({entryPoints:['src/shared-ar/imageFrontAnalysis.ts'],bundle:true,write:false,format:'iife',globalName:'FrontAnalysis'}).outputFiles[0].text});
 const results=await page.evaluate(()=>{
  const rows=[];
  for(const shape of ['round','rectangle','cat-eye']) for(const perspective of [false,true]){
   const c=document.createElement('canvas');c.width=640;c.height=320;const ctx=c.getContext('2d');
   ctx.fillStyle='#212935';ctx.strokeStyle='#7e4431';ctx.lineWidth=10;
   const eyes=[{x:180,y:170},{x:450,y:170}];
   for(let side=0;side<2;side++) {ctx.save();ctx.translate(eyes[side].x,eyes[side].y);const s=perspective&&side===1?.75:1;ctx.scale(s,s);ctx.beginPath();
    if(shape==='round')ctx.ellipse(0,0,90,70,0,0,Math.PI*2);
    else if(shape==='rectangle')ctx.roundRect(-90,-65,180,130,20);
    else {ctx.moveTo(-100,-65);ctx.quadraticCurveTo(0,-35,90,-45);ctx.bezierCurveTo(90,80,-80,80,-100,-65);}ctx.closePath();ctx.fill();ctx.stroke();ctx.restore();
   }
   ctx.strokeStyle='#7e4431';ctx.lineWidth=10;ctx.beginPath();ctx.moveTo(270,150);ctx.lineTo(365,150);ctx.stroke();
   ctx.strokeStyle='#111';ctx.lineWidth=12;ctx.beginPath();ctx.moveTo(95,125);ctx.lineTo(150,40);ctx.lineTo(280,75);ctx.moveTo(535,130);ctx.lineTo(615,65);ctx.stroke();
   const result=FrontAnalysis.analyzeImageFront(c,eyes,270);
   rows.push({shape,perspective,accepted:!!result,lenses:result?.lenses.length,correction:result?.perspective,source:result?.canvas.toDataURL(),ratio:result?.lenses.map(l=>{const ys=l.outer.map(p=>p.y);return Math.max(...ys)-Math.min(...ys)})});
  }
  const double=document.createElement('canvas');double.width=640;double.height=320;const d=double.getContext('2d');d.fillStyle='#222';d.beginPath();d.ellipse(180,170,90,70,0,0,Math.PI*2);d.ellipse(450,170,90,70,0,0,Math.PI*2);d.fill();d.strokeStyle='#b58b41';d.lineWidth=6;d.beginPath();d.moveTo(180,88);d.lineTo(450,88);d.moveTo(265,150);d.lineTo(365,150);d.stroke();const bar=FrontAnalysis.analyzeImageFront(double,[{x:180,y:170},{x:450,y:170}],270);if(!bar)throw new Error('double bridge analysis rejected');const alpha=bar.canvas.getContext('2d').getImageData(Math.round(bar.bridge.x),Math.round(bar.bridge.y-82),1,1).data[3];if(alpha<200)throw new Error('authored auxiliary bridge bar lost');
  const blank=document.createElement('canvas');blank.width=640;blank.height=320;const b=blank.getContext('2d');b.fillStyle='#333';b.fillRect(0,0,640,320);if(FrontAnalysis.analyzeImageFront(blank,[{x:180,y:170},{x:450,y:170}],270)!==null)throw new Error('unsegmented background accepted as lenses');
  return rows;
 });
 for(const r of results){assert(r.accepted,`${r.shape}: two filled lenses should be reconstructed`);assert.equal(r.lenses,2);if(r.perspective)assert(Math.max(...r.ratio)/Math.min(...r.ratio)<1.15,`${r.shape}: projected scale asymmetry should be corrected`);}
 console.table(results.map(({source,...r})=>r));console.log('PASS: semantic lens contours and gated perspective correction');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1});
