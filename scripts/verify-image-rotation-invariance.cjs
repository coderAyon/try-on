const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');
(async () => {
 const browser = await puppeteer.launch({headless:true, executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 try {
 const page=await browser.newPage();
 await page.addScriptTag({content:buildSync({entryPoints:['extension/src/utils/prepareEyewear.ts'],bundle:true,write:false,format:'iife',globalName:'Preparation'}).outputFiles[0].text});
 const results=await page.evaluate(()=>{
  const rows=[];
  for(const shape of ['round','rectangle']) for(const angle of [0,-.55,-.3,.3,.55]) {
   const canvas=document.createElement('canvas'); canvas.width=800;canvas.height=800;
   const c=canvas.getContext('2d');c.fillStyle='#f4f4f4';c.fillRect(0,0,800,800);
   c.translate(400,400);c.rotate(angle);
   c.fillStyle='#273343';c.strokeStyle='#151515';c.lineWidth=8;
   for(const x of [-125,125]){c.beginPath();if(shape==='round') c.ellipse(x,0,85,65,0,0,Math.PI*2);else c.roundRect(x-85,-65,170,130,24);c.fill();c.stroke();}
   c.beginPath();c.moveTo(-40,-20);c.quadraticCurveTo(0,-40,40,-20);c.stroke();
   const p=Preparation.prepareEyewear(canvas);
   rows.push({shape,angle,roll:p.geometry.roll,span:p.geometry.lensSpan,aspect:p.canvas.width/p.canvas.height});
  }
  return rows;
 });
 console.table(results);
 for(const r of results){const baseline=results.find(x=>x.shape===r.shape&&x.angle===0);assert(Math.abs(r.roll)<.025,`${r.shape} ${r.angle}: source tilt still baked into mesh`);assert(Math.abs(r.span/baseline.span-1)<.08,`${r.shape} ${r.angle}: optical spacing changed with rotation`);assert(Math.abs(r.aspect/baseline.aspect-1)<.12,`${r.shape} ${r.angle}: front aspect changed with rotation`);}
 console.log('PASS: optical spacing and front aspect preserved across 10 shape/rotation cases');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
