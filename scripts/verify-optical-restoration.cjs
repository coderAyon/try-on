const assert=require('node:assert/strict');
const puppeteer=require('puppeteer');const {buildSync}=require('esbuild');
(async()=>{
 const browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 try{
  const page=await browser.newPage();await page.addScriptTag({content:buildSync({entryPoints:['src/shared-ar/opticalAppearance.ts'],bundle:true,write:false,format:'iife',globalName:'Optics'}).outputFiles[0].text});
  const results=await page.evaluate(()=>{
   const results=[];
   for(const tint of ['olive','blue','dark-green','clear'])for(const shape of ['ellipse','square'])for(const mode of ['arm','side-arm','stripe','reflection','clean']){
    const canvas=document.createElement('canvas');canvas.width=260;canvas.height=200;const ctx=canvas.getContext('2d');
    const color=tint==='olive'?[83,88,59]:tint==='blue'?[30,91,140]:tint==='dark-green'?[35,48,39]:[145,163,178];
    const polygon=[];for(let i=0;i<128;i++){const t=i*Math.PI*2/128;const r=shape==='ellipse'?1:1/Math.max(Math.abs(Math.cos(t)),Math.abs(Math.sin(t)));polygon.push({x:130+Math.cos(t)*100*r,y:100+Math.sin(t)*76*r});}
    const lens={center:{x:130,y:100},inner:polygon,outer:polygon,color,opacity:.8};
    const gradient=ctx.createLinearGradient(0,20,0,180);gradient.addColorStop(0,`rgba(${color.join(',')},${tint==='clear'?.45:1})`);gradient.addColorStop(1,`rgba(${color.map(v=>v+18).join(',')},${tint==='clear'?.45:1})`);
    ctx.fillStyle=gradient;ctx.beginPath();polygon.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.fill();
    const clean=ctx.getImageData(0,0,260,200).data;
    if(mode==='arm'){ctx.strokeStyle='#111';ctx.lineWidth=12;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(112,25);ctx.lineTo(142,89);ctx.stroke();}
    if(mode==='side-arm'){ctx.strokeStyle='#111';ctx.lineWidth=12;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(30,70);ctx.lineTo(85,98);ctx.stroke();}
    if(mode==='stripe'){ctx.strokeStyle='#111';ctx.lineWidth=12;ctx.beginPath();ctx.moveTo(100,10);ctx.lineTo(170,190);ctx.stroke();}
    if(mode==='reflection'){ctx.fillStyle='rgba(255,255,255,.5)';ctx.beginPath();ctx.ellipse(100,67,30,12,-.4,0,Math.PI*2);ctx.fill();}
    const before=ctx.getImageData(0,0,260,200).data;
    const count=Optics.restoreOpticalAppearance(canvas,[lens])[0];const after=ctx.getImageData(0,0,260,200).data;
    let errors=0,changed=0,originalError=0;
    for(let y=mode==='side-arm'?80:50;y<(mode==='side-arm'?98:85);y++)for(let x=mode==='side-arm'?60:121;x<(mode==='side-arm'?85:139);x++){
      const p=(y*260+x)*4;for(let k=0;k<4;k++){errors+=Math.abs(after[p+k]-clean[p+k]);originalError+=Math.abs(before[p+k]-clean[p+k]);}
    }
    for(let p=0;p<before.length;p++)if(before[p]!==after[p])changed++;
    results.push({tint,shape,mode,count,errorRatio:errors/Math.max(1,originalError),changed});
   }
   return results;
  });
  for(const r of results){if(r.mode==='arm'||r.mode==='side-arm'){assert(r.count>100,JSON.stringify(r));assert(r.errorRatio<.35,JSON.stringify(r));}else assert.equal(r.changed,0,JSON.stringify(r));}
  console.table(results);console.log('PASS: opaque/translucent temple restoration; gradients, reflections, clean lenses and spanning artwork protected');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
