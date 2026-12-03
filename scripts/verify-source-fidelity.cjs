const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

// Generated inputs vary independently of product names or fixture URLs. The
// oracle is the source's pixels and shape, not the reconstruction's metadata.
(async () => {
  const browser = await puppeteer.launch({headless:true, executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page = await browser.newPage();
    await page.addScriptTag({content:buildSync({entryPoints:['src/shared-ar/imageFrontAnalysis.ts'],bundle:true,write:false,format:'iife',globalName:'Analysis'}).outputFiles[0].text});
    const results = await page.evaluate(() => {
      const results = [];
      for (const style of ['round','rectangle','cat-eye','asymmetric'])
      for (const scale of [.7,1,1.4])
      for (const tint of ['#135e91','#745b31','#333333']) {
        const c = document.createElement('canvas'); c.width=700; c.height=350;
        const ctx=c.getContext('2d'), span=230*scale;
        const eyes=[{x:350-span/2,y:180},{x:350+span/2,y:180}];
        for(let side=0;side<2;side++) {
          ctx.save();ctx.translate(eyes[side].x,eyes[side].y);ctx.scale(scale,scale);
          const gradient=ctx.createLinearGradient(-80,-60,80,60);
          gradient.addColorStop(0,tint);gradient.addColorStop(1,'#b9bdc5');
          ctx.fillStyle=gradient;ctx.strokeStyle='#a77332';ctx.lineWidth=7;ctx.beginPath();
          if(style==='round')ctx.ellipse(0,0,80,64,0,0,Math.PI*2);
          else if(style==='rectangle')ctx.roundRect(-80,-55,160,110,12);
          else {ctx.moveTo(-85,-55);ctx.lineTo(80,style==='asymmetric'&&side===1?-20:-50);ctx.bezierCurveTo(85,65,-75,70,-85,-55);}
          ctx.closePath();ctx.fill();ctx.stroke();ctx.restore();
        }
        ctx.strokeStyle='#a77332';ctx.lineWidth=6*scale;ctx.beginPath();ctx.moveTo(eyes[0].x+70*scale,165);ctx.lineTo(eyes[1].x-70*scale,165);ctx.stroke();
        const r=Analysis.analyzeImageFront(c,eyes,span);
        if(!r)throw new Error(`analysis rejected ${style}/${scale}/${tint}`);
        if(r.perspective!=='unchanged')throw new Error(`unjustified shape correction ${style}`);
        const out=r.canvas.getContext('2d');let maxError=0;
        for(let side=0;side<2;side++)for(let y=-25;y<=25;y+=5)for(let x=-35;x<=35;x+=5){
          const sx=Math.round(eyes[side].x+x*scale),sy=Math.round(eyes[side].y+y*scale);
          const ox=Math.round(r.lenses[side].center.x+x*scale),oy=Math.round(r.lenses[side].center.y+y*scale);
          const a=ctx.getImageData(sx,sy,1,1).data,b=out.getImageData(ox,oy,1,1).data;
          for(let k=0;k<4;k++)maxError=Math.max(maxError,Math.abs(a[k]-b[k]));
        }
        // Outline must follow broad authored corners, rather than a stock ellipse.
        let retained=0,total=0;
        for(let side=0;side<2;side++)for(const p of r.lenses[side].outer){
          const x=p.x-r.lenses[side].center.x+eyes[side].x;
          const y=p.y-r.lenses[side].center.y+eyes[side].y;
          let near=false;
          for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++)
            if(ctx.getImageData(Math.round(x+dx),Math.round(y+dy),1,1).data[3]>128)near=true;
          total++;if(near)retained++;
        }
        results.push({style,scale,tint,maxError,contourSupport:retained/total});
      }
      return results;
    });
    for(const r of results){assert(r.maxError<=2,JSON.stringify(r));assert(r.contourSupport>.98,JSON.stringify(r));}
    console.log(`PASS ${results.length} varied source designs: optical pixel error <=2/255, source-supported contours >98%, no forced symmetry.`);
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
