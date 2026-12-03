const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { buildSync } = require('esbuild');
const puppeteer = require('puppeteer');

// Full unpacked-extension path: product -> preparation -> packaged local AI ->
// face detection -> fitted WebGL -> final camera composite. Extra product files
// can be supplied on the command line; no production rule recognizes fixtures.
(async () => {
  const root = process.cwd();
  const server = http.createServer((req,res) => {
    if(req.url==='/') {res.setHeader('Content-Type','text/html');return res.end('<body></body>');}
    const file=path.resolve(root,'.'+decodeURIComponent(req.url.split('?')[0]));
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await puppeteer.launch({headless:true,pipe:true,
      executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',
      enableExtensions:[path.join(root,'extension')],
      args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']});
    const target=await browser.waitForTarget(t=>t.type()==='service_worker');
    const id=new URL(target.url()).host;
    const page=await browser.newPage(); await page.setViewport({width:1200,height:900});
    const base=`http://127.0.0.1:${server.address().port}`;
    await page.goto(base);
    await page.addScriptTag({content:buildSync({entryPoints:['scripts/semantic-preview-entry.ts'],
      bundle:true,write:false,format:'iife',globalName:'Products'}).outputFiles[0].text});
    const files=[...process.argv.slice(2), 'scripts/fixtures/rayban-2140-front.jpg',
      'scripts/fixtures/rayban-2140-quarter.jpg','public/models/reference-frames/rectangle.png',
      'public/models/reference-frames/aviator.png','public/models/reference-frames/cat-eye.png'];
    const inputs=files.map(file=>({name:path.basename(file),url:`data:image/${file.endsWith('.jpg')?'jpeg':'png'};base64,${fs.readFileSync(file).toString('base64')}`}));
    await page.evaluate(async ({id,base})=>{
      window.framesTest=document.createElement('iframe');framesTest.src=`chrome-extension://${id}/dist/tracker/index.html?validate3d=1`;
      framesTest.style.cssText='width:780px;height:373px;border:0';document.body.append(framesTest);
      await new Promise(resolve=>framesTest.onload=resolve);
      window.portTest=new MessageChannel();window.awaiting=null;
      portTest.port1.onmessage=({data})=>{
        if(data.type==='error')awaiting?.reject(new Error(data.error));
        else if(awaiting?.type===data.type)awaiting.resolve(data);
      };
      window.response=(type,send)=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error(`Timeout awaiting ${type}`)),90000);
        awaiting={type,resolve:data=>{clearTimeout(timer);awaiting=null;resolve(data);},reject:e=>{clearTimeout(timer);reject(e);}};send();
      });
      await response('ready',()=>framesTest.contentWindow.postMessage({type:'lumen-tracker-connect'},`chrome-extension://${id}`,[portTest.port2]));
      const img=new Image();img.src=base+'/public/models_faces/female_oval.jpg';await img.decode();
      window.faceTest=document.createElement('canvas');faceTest.width=640;faceTest.height=480;
      const c=faceTest.getContext('2d'),scale=Math.max(640/img.width,480/img.height);
      c.drawImage(img,(640-img.width*scale)/2,(480-img.height*scale)/2,img.width*scale,img.height*scale);
      const bitmap=await createImageBitmap(faceTest);
      const detected=await response('result',()=>portTest.port1.postMessage({type:'frame',bitmap},[bitmap]));
      detected.overlay?.close();if(!detected.landmarks)throw new Error('Reference face not detected');
      window.landmarksTest=detected.landmarks;
      window.timeTest=performance.now();
    },{id,base});
    const rows=[];
    for(const input of inputs) {
      const row=await page.evaluate(async input=>{
        const img=new Image();img.src=input.url;await img.decode();
        const prepared=Products.prepareEyewear(img),bitmap=await createImageBitmap(prepared.canvas);
        const loaded=await response('model_loaded',()=>portTest.port1.postMessage({type:'set_image_model',requestId:1,
          imageBitmap:bitmap,geometry:prepared.geometry,id:'product-image'},[bitmap]));
        if(!loaded.success)throw new Error(input.name+': '+loaded.error);
        const views=[];
        for(const [width,height] of [[520,255],[780,373],[350,450]]) {
          framesTest.style.width=width+'px';framesTest.style.height=height+'px';
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          timeTest+=400;
          const data=await response('validated_pose',()=>portTest.port1.postMessage({type:'validate_pose',
            landmarks:landmarksTest,width:640,height:480,now:timeTest,snapshot:true}));
          if(!data.visible)throw new Error('Fitted mesh invisible');
          const overlay=new Image();overlay.src=data.snapshot;await overlay.decode();
          const alpha=document.createElement('canvas');alpha.width=640;alpha.height=480;
          const a=alpha.getContext('2d');a.drawImage(overlay,0,0,640,480);
          const pixels=a.getImageData(0,0,640,480).data;let x0=640,y0=480,x1=0,y1=0,count=0;
          for(let y=0;y<480;y++)for(let x=0;x<640;x++)if(pixels[(y*640+x)*4+3]>127){
            x0=Math.min(x,x0);y0=Math.min(y,y0);x1=Math.max(x,x1);y1=Math.max(y,y1);count++;
          }
          const picture=document.createElement('canvas');picture.width=640;picture.height=480;
          const c=picture.getContext('2d');c.translate(640,0);c.scale(-1,1);
          c.drawImage(faceTest,0,0);c.drawImage(overlay,0,0,640,480);
          views.push({width,height,bounds:[x0,y0,x1,y1],count,picture:picture.toDataURL(),backing:[overlay.width,overlay.height]});
        }
        return {name:input.name,source:input.url,prepared:prepared.canvas.toDataURL(),processing:loaded.processing,
          perspective:prepared.geometry.perspective,views};
      },input);
      for(const view of row.views) {
        assert(view.count>200,`${row.name}: empty frame`);
        assert.deepEqual(view.bounds,row.views[0].bounds,`${row.name}: resizing the mirror changed fitted geometry`);
        assert.equal(view.backing[0]/view.backing[1],640/480,`${row.name}: camera and overlay differ in aspect`);
      }
      rows.push(row);console.log('PASS actual image + local AI + fitted rendering:',row.name,row.processing,row.views[0].bounds);
    }
    fs.mkdirSync('scratch/real-image-rendering',{recursive:true});
    const summary=rows.map(({source,prepared,views,...row})=>({...row,views:views.map(({picture,...v})=>v)}));
    fs.writeFileSync('scratch/real-image-rendering/metrics.json',JSON.stringify(summary,null,2));
    await page.evaluate(()=>{framesTest.remove();portTest.port1.close();});
    await page.setContent('<body style="margin:0;padding:24px;background:#edf1f4;color:#18232c;font:14px Arial"><h2>Source → prepared front → fitted render</h2><p>Actual packaged local AI; same source proportions across 3 mirror sizes. Hidden geometry remains estimated.</p><main></main></body>');
    await page.evaluate(async rows=>{
      for(const row of rows){
        const section=document.createElement('section');section.style.cssText='padding:12px 0;border-top:1px solid #aab4bd';
        const label=document.createElement('p');label.textContent=row.name+' — '+row.processing;section.append(label);
        const images=document.createElement('div');images.style.cssText='display:flex;gap:24px;align-items:center';section.append(images);
        for(const url of [row.source,row.prepared,row.views[0].picture]){
          const img=new Image();img.src=url;await img.decode();img.style.cssText='width:340px;height:255px;object-fit:contain';images.append(img);
        }
        document.querySelector('main').append(section);
      }
    },rows);
    await page.screenshot({path:'scratch/real-image-rendering/comparison.png',fullPage:true});
    console.log(`PASS ${rows.length} products × 3 viewport shapes through actual extension AI and WebGL. Artifact: scratch/real-image-rendering/comparison.png`);
  } finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});
