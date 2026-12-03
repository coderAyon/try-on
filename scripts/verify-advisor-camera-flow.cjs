const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {buildSync}=require('esbuild');const puppeteer=require('puppeteer');
(async()=>{
 const root=process.cwd(),server=http.createServer((req,res)=>{
  if(req.url==='/')return res.end('<body style="margin:0"></body>');
  const file=path.resolve(root,'public','.'+decodeURIComponent(req.url.split('?')[0]));
  if(!file.startsWith(path.join(root,'public')+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
  if(file.endsWith('.wasm'))res.setHeader('Content-Type','application/wasm');fs.createReadStream(file).pipe(res);
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 try{
  browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage();await page.setViewport({width:1200,height:900});await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.addScriptTag({content:buildSync({stdin:{resolveDir:root,contents:`export {default as React} from 'react';export {createRoot} from 'react-dom/client';export {LandmarkGlassesTryOn} from './src/components/Viewport/LandmarkGlassesTryOn';export {AIFitAdvisorModal} from './src/components/Modals/AIFitAdvisorModal';export {SUNGLASSES_CATALOG} from './src/data/catalog';`},bundle:true,write:false,format:'iife',globalName:'Harness',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text});
  const result=await page.evaluate(async missingModel=>{
   const {React,createRoot,LandmarkGlassesTryOn,AIFitAdvisorModal,SUNGLASSES_CATALOG:products}=Harness;
   const wait=ms=>new Promise(r=>setTimeout(r,ms));
   const images=await Promise.all(['female_oval.jpg','male_square.jpg'].map(async name=>{const image=new Image();image.src='/models_faces/'+name;await image.decode();return image;}));
   const source=document.createElement('canvas');source.width=640;source.height=480;const ctx=source.getContext('2d');
   let current=0;const draw=()=>{ctx.fillStyle='#ddd';ctx.fillRect(0,0,640,480);const image=images[current],scale=Math.min(640/image.width,480/image.height);ctx.drawImage(image,(640-image.width*scale)/2,(480-image.height*scale)/2,image.width*scale,image.height*scale);};draw();
   const timer=setInterval(draw,50);const stream=source.captureStream(20);
   Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>stream});
   const container=document.createElement('div');document.body.append(container);const root=createRoot(container);
   const active=missingModel?{...products[0],model:{path:'/missing-frame.glb'}}:products[0];
   let latest;const empty={fps:0,faceDetected:false,landmarksCount:0,estimatedIpdMm:63,trackingConfidence:0,depthOcclusionActive:false,headYaw:0,headPitch:0,headRoll:0};
   function App(){const[stats,setStats]=React.useState(empty);latest=stats;return React.createElement(React.Fragment,null,
    React.createElement('div',{style:{width:640,height:480}},React.createElement(LandmarkGlassesTryOn,{product:active,variantIndex:0,onStatsUpdate:setStats,mirror:false})),
    React.createElement(AIFitAdvisorModal,{isOpen:true,onClose:()=>{},onSelectProduct:()=>{},stats,products,cameraEnabled:true,onEnableCamera:()=>{},activeProduct:products[0],mirror:false,cameraMessage:'',cameraError:''}));}
   root.render(React.createElement(App));const rows=[];
   try{
    for(const index of [0,1,0]){
     current=index;draw();const started=Date.now();let observed;
     while(Date.now()-started<25000){await wait(150);const summary=container.querySelector('.fit-summary h3');
      if(Date.now()-started>2500&&summary&&latest?.faceMeasurements){
       const shape=latest.faceMeasurements.shape;
       if((index===0&&shape==='Round')||(index===1&&shape==='Square')){observed={shape,heading:summary.textContent,ratio:latest.faceMeasurements.heightToWidth,frames:[...container.querySelectorAll('[data-fit-product]')].map(e=>e.dataset.fitProduct)};break;}
      }
     }
     if(!observed)throw new Error('Camera → measurements → advisor did not update: '+JSON.stringify(latest));
     rows.push(observed);
    }
    return rows;
   }finally{root.unmount();clearInterval(timer);stream.getTracks().forEach(t=>t.stop());container.remove();}
  },process.argv.includes('--unavailable-model'));
  assert.notDeepEqual(result[0].frames,result[1].frames);assert.deepEqual(result[0].frames,result[2].frames);
  console.log('PASS actual canvas camera → VIDEO MediaPipe → live React advisor A/B/A:',JSON.stringify(result));
 }finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
