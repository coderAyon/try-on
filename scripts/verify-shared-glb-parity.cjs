const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');
(async () => {
 const root=process.cwd();
 const server=http.createServer((req,res)=>{
  if(req.url==='/') return res.end('<body></body>');
  const file=path.resolve(root,'.'+decodeURIComponent(req.url.split('?')[0]));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
  fs.createReadStream(file).pipe(res);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 let browser;
 try {
  browser=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,pipe:true,enableExtensions:[path.join(root,'extension')]});
  const target=await browser.waitForTarget(t=>t.type()==='service_worker');
  const id=new URL(target.url()).host,base=`http://127.0.0.1:${server.address().port}`;
  const page=await browser.newPage();await page.goto(base);
  const code=buildSync({stdin:{contents:`export * as THREE from 'three'; export {loadImportedEyewear} from './src/utils/importedEyewear'; export {EyewearRig,eyewearPose,StableEyewearPose} from './src/utils/landmarkEyewear'; export {placeEyewear} from './src/shared-ar/EyewearFittingEngine';`,resolveDir:root},bundle:true,write:false,format:'iife',globalName:'DemoReference'}).outputFiles[0].text;
  await page.addScriptTag({content:code});
  const results=await page.evaluate(async ({id,base})=>{
   const {THREE,loadImportedEyewear,EyewearRig,eyewearPose,StableEyewearPose,placeEyewear}=DemoReference;
   const model=await loadImportedEyewear({path:base+'/public/models/ray-ban_new.glb',lensMeshes:['obj9_mat2_0','obj10_mat2_0','obj11_mat3_0','obj12_mat4_0']});
   const rig=new EyewearRig(model,'default-validation-frame'),root=new THREE.Group();root.add(rig.group);
   const stable=new StableEyewearPose();
   const iframe=document.createElement('iframe');iframe.style.cssText='width:640px;height:480px;border:0';
   iframe.src=`chrome-extension://${id}/dist/tracker/index.html?validate3d=1`;document.body.append(iframe);
   await new Promise(r=>iframe.onload=r);
   const channel=new MessageChannel();
   let waiting;
   channel.port1.onmessage=({data})=>waiting?.(data);
   function response(send) {return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Parity response timeout')),25000);waiting=data=>{clearTimeout(timer);if(data.type==='error')reject(new Error(data.error));else resolve(data);};send();});}
   await response(()=>iframe.contentWindow.postMessage({type:'lumen-tracker-connect'},`chrome-extension://${id}`,[channel.port2]));
   const cases=[];let now=1000;
   for(const [yaw,pitch,roll,zoom,scale] of [[0,0,0,1,1],[.45,0,0,1,1],[-.45,0,0,1,1],[0,.25,0,1,1],[0,-.25,0,1,1],[0,0,.3,1,1],[0,0,-.3,1,1],[0,0,0,.7,1],[0,0,0,1.3,1],[0,0,0,1,1.2]]) {
    const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch,yaw,roll,'YXZ'));
    const landmarks=Array.from({length:468},()=>({x:.5,y:.5,z:0}));
    for(const [i,x,y,z] of [[10,0,130,-20],[152,0,-160,-20],[168,0,25,10],[33,-75,0,0],[133,-45,0,0],[263,75,0,0],[362,45,0,0],[127,-135,5,-35],[356,135,5,-35],[234,-140,-30,-20],[454,140,-30,-20]]) {
     const p=new THREE.Vector3(x,y,z).multiplyScalar(zoom).applyQuaternion(q);landmarks[i]={x:.5+p.x/640,y:.5-p.y/480,z:-p.z/640};
    }
    const calibration={scale,verticalOffsetMm:2,horizontalOffsetMm:1,depthOffsetMm:1};
    let actual;
    for(let n=0;n<12;n++) {
     now+=50;const pose=stable.update(eyewearPose(landmarks,640,480),now);placeEyewear(root,rig,pose,now,calibration);
     actual=await response(()=>channel.port1.postMessage({type:'validate_pose',landmarks,width:640,height:480,now,calibration}));
    }
    const expected=[...root.position.toArray(),...root.quaternion.toArray(),root.scale.x];
    const values=[...actual.position,...actual.quaternion,actual.scale];
    cases.push({yaw,pitch,roll,zoom,scale,maxError:Math.max(...values.map((v,i)=>Math.abs(v-expected[i]))),visible:actual.visible});
   }
   const image=new Image();image.src=base+'/public/models_faces/female_oval.jpg';await image.decode();
   const bitmap=await createImageBitmap(image);
   const detection=await response(()=>channel.port1.postMessage({type:'frame',bitmap},[bitmap]));
   detection.overlay?.close();
   if(!detection.landmarks) throw new Error('Real face landmarks missing');
   const occlusion=[];
   for(const yaw of [-.5,0,.5]) {
    const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(0,yaw,0));
    const landmarks=detection.landmarks.map(p=>{
     const v=new THREE.Vector3((p.x-.5)*image.width,(.5-p.y)*image.height,-p.z*image.width).applyQuaternion(q);
     return {x:.5+v.x/image.width,y:.5-v.y/image.height,z:-v.z/image.width};
    });
    for(let n=0;n<20;n++) {now+=50;await response(()=>channel.port1.postMessage({type:'validate_pose',landmarks,width:image.width,height:image.height,now,calibration:{}}));}
    const capture=async enabled=>{
     const r=await response(()=>channel.port1.postMessage({type:'validate_pose',landmarks,width:image.width,height:image.height,now,calibration:{},snapshot:true,occlusion:enabled}));
     const im=new Image();im.src=r.snapshot;await im.decode();const c=document.createElement('canvas');c.width=im.width;c.height=im.height;
     const ctx=c.getContext('2d');ctx.drawImage(im,0,0);return {data:ctx.getImageData(0,0,c.width,c.height).data,url:r.snapshot};
    };
    const enabled=await capture(true),disabled=await capture(false);
    let hidden=0;for(let i=3;i<enabled.data.length;i+=4) if(disabled.data[i]>enabled.data[i]+20) hidden++;
    occlusion.push({yaw,hidden,snapshot:enabled.url});
   }
   rig.dispose();channel.port1.close();iframe.remove();return {cases,occlusion};
  },{id,base});
  for(const result of results.cases){assert(result.visible);assert(result.maxError<1e-5,JSON.stringify(result));}
  fs.mkdirSync('scratch/glb-parity',{recursive:true});
  console.log('Depth measurements',results.occlusion.map(({yaw,hidden})=>({yaw,hidden})));
  for(const result of results.occlusion){
   fs.writeFileSync('scratch/glb-parity/yaw-'+result.yaw+'.png',Buffer.from(result.snapshot.split(',')[1],'base64'));
   // A front-facing frame with nasal clearance may be fully visible.
   // Side views must still hide the far arm behind the measured face.
   if(result.yaw!==0) assert(result.hidden>10,'Depth mask must hide the far side at yaw '+result.yaw);
  }
  console.table(results.cases);console.log('Occluded pixels:',results.occlusion.map(({yaw,hidden})=>({yaw,hidden})));
  console.log('PASS: GLB transforms match demo fitting across 10 sequences; real-face landmark fixture depth mask hides far-side geometry in both turns. Frontal contact is checked by verify-catalog-models. No physical webcam claim.');
 } finally {await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

