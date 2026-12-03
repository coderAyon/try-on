const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {buildSync}=require('esbuild');const puppeteer=require('puppeteer');
(async()=>{
 const root=process.cwd();const server=http.createServer((req,res)=>{
  if(req.url==='/')return res.end('<body></body>');
  if(req.url==='/fixture.png'&&process.argv[2])return fs.createReadStream(process.argv[2]).pipe(res);
  const file=path.resolve(root,'public','.'+decodeURIComponent(req.url.split('?')[0]));
  if(!file.startsWith(path.join(root,'public')+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
  if(file.endsWith('.wasm'))res.setHeader('Content-Type','application/wasm');fs.createReadStream(file).pipe(res);
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 try{
  browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.addScriptTag({content:buildSync({stdin:{resolveDir:root,contents:`export * as THREE from 'three';export {createFaceDetector} from './src/utils/faceDetector';export {loadEyewearCADModel} from './src/utils/cadModelManager';export {SUNGLASSES_CATALOG} from './src/data/catalog';export {eyewearPose,EyewearRig} from './src/utils/landmarkEyewear';export {placeEyewear} from './src/shared-ar/EyewearFittingEngine';`},bundle:true,write:false,format:'iife',globalName:'Test'}).outputFiles[0].text});
  const rows=await page.evaluate(async useUser=>{
   const {THREE,createFaceDetector,loadEyewearCADModel,SUNGLASSES_CATALOG,eyewearPose,EyewearRig,placeEyewear}=Test;
   const detector=await createFaceDetector('IMAGE'),im=new Image();im.src=useUser?'/fixture.png':'/models_faces/male_square.jpg';await im.decode();
   const points=detector.detect(im).faceLandmarks[0];detector.close();if(!points)throw new Error('Fixture face unavailable');
   const triangles=await(await fetch('/tracking/face-triangles.json')).json();
   const skinGeometry=new THREE.BufferGeometry();skinGeometry.setIndex(triangles);
   const skin=new THREE.Mesh(skinGeometry,new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));skin.updateMatrixWorld(true);
   const ray=new THREE.Raycaster(),v=new THREE.Vector3(),rows=[];
   for(const id of ['imported-stylized-brow','matsuda-m2026','rayban-wayfarer-classic']){
    const p=SUNGLASSES_CATALOG.find(p=>p.id===id),model=await loadEyewearCADModel(p,p.variants[0]);
    for(const yaw of [-.65,0,.65])for(const pitch of [0,.25]){
     const rotation=new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch,yaw,0,'YXZ'));
     const landmarks=points.map(p=>{const v=new THREE.Vector3((p.x-.5)*im.width,(.5-p.y)*im.height,-p.z*im.width).applyQuaternion(rotation);return{x:.5+v.x/im.width,y:.5-v.y/im.height,z:-v.z/im.width};});
     const pose=eyewearPose(landmarks,im.width,im.height),rig=new EyewearRig(model,id),baseline=new EyewearRig(model,id);
     const correctedRoot=new THREE.Group(),baselineRoot=new THREE.Group();correctedRoot.add(rig.group);baselineRoot.add(baseline.group);
     const start=performance.now();placeEyewear(correctedRoot,rig,pose,1000);const firstFitMs=performance.now()-start;
     const frontBefore=rig.group.children.map(m=>new Float32Array(m.geometry.attributes.position.array));
     baselineRoot.position.copy(correctedRoot.position);baselineRoot.quaternion.copy(correctedRoot.quaternion);baselineRoot.scale.copy(correctedRoot.scale);baselineRoot.updateMatrixWorld(true);
     const left=baselineRoot.worldToLocal(pose.leftTemple.clone()),right=baselineRoot.worldToLocal(pose.rightTemple.clone());baseline.fitTemples(left,right,1000);
     skinGeometry.setAttribute('position',new THREE.Float32BufferAttribute(pose.surface.flatMap(p=>p.toArray()),3));skinGeometry.computeBoundingSphere();
     const inverse=pose.quaternion.clone().invert();
     const measure=which=>{
      let tested=0,inside=0,minGap=Infinity;
      for(const m of which.group.children){const p=m.geometry.attributes.position;
       // Sample dense meshes uniformly; the independent oracle raycasts skin.
       for(let i=0;i<p.count;i+=Math.max(1,Math.floor(p.count/3000))){
        if(p.getZ(i)>=which.hingeDepth-.2||Math.abs(p.getX(i))<which.eyeDistance*.65)continue;
        v.fromBufferAttribute(p,i).applyMatrix4(m.matrixWorld).sub(pose.bridge).applyQuaternion(inverse).divideScalar(pose.eyeSpan);
        const sign=v.x<0?-1:1;ray.set(new THREE.Vector3(sign*3,v.y,v.z),new THREE.Vector3(-sign,0,0));
        const hit=ray.intersectObject(skin,false)[0];if(!hit||hit.point.x*sign<.6)continue;
        const gap=(v.x-hit.point.x)*sign;minGap=Math.min(minGap,gap);tested++;if(gap<-.005)inside++;
       }
      }return{tested,inside,minGapMm:minGap===Infinity?null:minGap*63};
     };
     const before=measure(baseline),after=measure(rig);
     const rigidFront=rig.group.children.every((m,mi)=>{const q=baseline.group.children[mi].geometry.attributes.position,p=m.geometry.attributes.position;for(let i=0;i<p.count;i++){if(q.getZ(i)<rig.hingeDepth)continue;for(let k=0;k<3;k++)if(p.array[i*3+k]!==q.array[i*3+k])return false;}return true;});
     const originalRoot=[...correctedRoot.position.toArray(),...correctedRoot.quaternion.toArray(),correctedRoot.scale.x];
     const contact={surface:pose.surface,origin:correctedRoot.worldToLocal(pose.bridge.clone()),scale:pose.eyeSpan/correctedRoot.scale.x};
     const s=performance.now();for(let i=1;i<=20;i++)rig.fitTemples(left,right,1000+i*33,contact);const repeatFitMs=(performance.now()-s)/20;
     const unchangedRoot=JSON.stringify(originalRoot)===JSON.stringify([...correctedRoot.position.toArray(),...correctedRoot.quaternion.toArray(),correctedRoot.scale.x]);
     rows.push({id,yaw,pitch,before,after,rigidFront,unchangedRoot,firstFitMs,repeatFitMs});rig.dispose();baseline.dispose();
    }
   }return rows;
  },!!process.argv[2]);
  fs.mkdirSync('scratch/temple-contact',{recursive:true});fs.writeFileSync('scratch/temple-contact/metrics.json',JSON.stringify(rows,null,2));console.log(JSON.stringify(rows,null,2));
  assert(rows.some(r=>r.before.inside>0),'Fixture did not reproduce buried arm');
  for(const r of rows){assert(r.rigidFront&&r.unchangedRoot,'Arm repair moved front/root');assert.equal(r.after.inside,0,`${r.id} still penetrates skin at yaw ${r.yaw}: ${r.after.minGapMm} mm`);}
  console.log(`PASS ${rows.length} actual-model turn/nod cases; arm contact resolved with identical root and front vertices.`);
 }finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
