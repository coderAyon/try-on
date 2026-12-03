const assert=require('node:assert/strict');const fs=require('node:fs');const puppeteer=require('puppeteer');const {buildSync}=require('esbuild');
(async()=>{const browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--enable-webgl','--ignore-gpu-blocklist']});try{
 const page=await browser.newPage();await page.setViewport({width:1200,height:1800,deviceScaleFactor:1});await page.setContent('<body style="margin:0;background:#edf0f3;font:14px Arial"></body>');
 await page.addScriptTag({content:buildSync({entryPoints:['scripts/semantic-preview-entry.ts'],bundle:true,write:false,format:'iife',globalName:'Semantic'}).outputFiles[0].text});
 const rows=[];
 for(const name of ['aviator','cat-eye','rectangle','round','square','wayfarer','quarter']){
  const file=name==='quarter'?'scripts/fixtures/rayban-2140-quarter.jpg':`public/models/reference-frames/${name}.png`;
  const url='data:image/'+(file.endsWith('.png')?'png':'jpeg')+';base64,'+fs.readFileSync(file).toString('base64');
  rows.push(await page.evaluate(async(name,url)=>{
   const {THREE,prepareEyewear,buildParametricEyewear3D,generateStudioEnvironment,createImageRimLayer,EyewearRig}=Semantic;
   const image=new Image();image.src=url;await image.decode();const began=performance.now();const prepared=prepareEyewear(image);const preparationMs=performance.now()-began;const g=prepared.geometry;
   const row=document.createElement('div');row.style.cssText='height:240px;display:flex;align-items:center;border-bottom:1px solid #aab';document.body.append(row);
   const label=document.createElement('div');label.style.width='120px';label.textContent=name+' / '+(g.perspective||'fallback');row.append(label);
   const source=document.createElement('canvas');source.width=260;source.height=200;source.style.width='260px';const ratio=Math.min(260/image.naturalWidth,200/image.naturalHeight);source.getContext('2d').drawImage(image,(260-image.naturalWidth*ratio)/2,(200-image.naturalHeight*ratio)/2,image.naturalWidth*ratio,image.naturalHeight*ratio);row.append(source);
   const model=buildParametricEyewear3D({canvas:prepared.canvas,geometry:g,id:name});
   const lensNames=['image-lens-left','image-lens-right'];const lensMeshes=lensNames.map(n=>model.getObjectByName(n));
   const stats={name,preparationMs:Math.round(preparationMs),semantic:!!g.lenses,lensCount:lensMeshes.filter(Boolean).length,rimCount:['image-rim-left','image-rim-right'].filter(n=>model.getObjectByName(n)?.geometry instanceof THREE.BufferGeometry && model.getObjectByName(n).geometry.index?.count > 0).length,sourceTextured:lensMeshes.every(l=>l&&l.material.map?.image===prepared.canvas&&l.geometry.getAttribute('uv')),restoredPixels:g.lenses?.map(l=>l.restoredPixels||0),perspective:g.perspective,eyeDistance:model.userData.eyeDistance,dimensions:g.lenses?.map(l=>[Math.max(...l.outer.map(p=>p.x))-Math.min(...l.outer.map(p=>p.x)),Math.max(...l.outer.map(p=>p.y))-Math.min(...l.outer.map(p=>p.y))])};
   if(g.lenses){const rim=createImageRimLayer(prepared.canvas,g.lenses);const ctx=rim.getContext('2d');stats.centerAlpha=g.lenses.map(l=>ctx.getImageData(Math.round(l.center.x),Math.round(l.center.y),1,1).data[3]);}
   const canvas=document.createElement('canvas');row.append(canvas);const renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:true});renderer.setSize(800,230);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;
   const scene=new THREE.Scene();const env=generateStudioEnvironment(renderer,'studio');scene.environment=env.texture;scene.add(new THREE.HemisphereLight(0xffffff,0x777777,1));const light=new THREE.DirectionalLight(0xffffff,2);light.position.set(-3,5,10);scene.add(light);
   const cam=new THREE.OrthographicCamera(-14,14,4,-4,.1,100);cam.position.set(0,0,25);cam.lookAt(0,0,0);
   const front=model.clone();front.position.set(-7,0,0);scene.add(front);model.position.set(7,0,0);model.rotation.y=.65;scene.add(model);renderer.render(scene,cam);
   // Metadata must survive face rig normalization without widening the bridge.
   const rigModel=buildParametricEyewear3D({canvas:prepared.canvas,geometry:g,id:name+'-rig'});const rig=new EyewearRig(rigModel,name+'-rig');stats.fittedEyeDistance=rig.eyeDistance;rig.dispose();
   return stats;
  },name,url));
 }
 await page.screenshot({path:'scratch/semantic-eyewear-contact-sheet.png',fullPage:true});
 for(const r of rows){assert(r.preparationMs<5000,`${r.name}: bounded CPU preparation`);assert(r.semantic,`${r.name}: real product must use semantic reconstruction`);assert.equal(r.lensCount,2);assert.equal(r.rimCount,2);assert(r.sourceTextured,`${r.name}: source optical appearance must survive reconstruction`);assert(r.centerAlpha.every(a=>a===0),`${r.name}: source lens pixels must be removed from rim`);assert(Math.abs(r.fittedEyeDistance-r.eyeDistance)<.0001,`${r.name}: rig must retain measured optical spacing`);}
 const quarter=rows.find(r=>r.name==='quarter');
 assert(quarter.restoredPixels[1]>1000,'opaque product photograph: old temple intrusion must be reconstructed');
 const clear=rows.find(r=>r.name==='cat-eye');
 assert(clear.restoredPixels.every(n=>n>200),'clear product photograph: both old temple intrusions must be reconstructed');
 console.table(rows);console.log(JSON.stringify(rows.map(r=>({name:r.name,dimensions:r.dimensions}))));console.log('PASS: 7 real products have independent optical meshes, source optical appearance, measured fit anchors and opaque/clear temple restoration');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1});
