const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');
(async () => {
  const browser = await puppeteer.launch({headless:true, executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page = await browser.newPage();
    await page.addScriptTag({content:buildSync({entryPoints:['src/shared-ar/imageFrontAnalysis.ts'],bundle:true,write:false,format:'iife',globalName:'Analysis'}).outputFiles[0].text});
    const rows = await page.evaluate(() => {
      const rows=[];
      for(const height of [64,90,130]) for(const shift of [-16,0,16]) {
        const canvas=document.createElement('canvas');canvas.width=640;canvas.height=260;
        const c=canvas.getContext('2d');c.fillStyle='#263342';c.strokeStyle='#111';c.lineWidth=6;
        for(const x of [190,450]){c.beginPath();c.roundRect(x-90,130-height/2,180,height,12);c.fill();c.stroke();}
        c.beginPath();c.moveTo(280,118);c.lineTo(360,118);c.stroke();
        const result=Analysis.analyzeImageFront(canvas,[{x:190+shift,y:130},{x:450-shift,y:130}],260-2*shift);
        if(!result)throw new Error(`Rejected height=${height}, seed shift=${shift}`);
        rows.push({height,shift,span:result.lensSpan});
      }
      return rows;
    });
    for(const r of rows)assert(Math.abs(r.span-260)<8,`Optical spacing must stay at 260px despite ambiguous tracing seeds: ${JSON.stringify(r)}`);
    console.table(rows);
    console.log('PASS: optical fit is stable across 9 lens height/tracing-seed combinations');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
