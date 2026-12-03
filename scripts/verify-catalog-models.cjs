const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { buildSync } = require('esbuild');
const puppeteer = require('puppeteer');

(async () => {
  const root = process.cwd(), requests = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/') return res.end('<body></body>');
    if (req.url === '/test-face.png' && process.argv[2]) { res.setHeader('Content-Type','image/png'); return fs.createReadStream(process.argv[2]).pipe(res); }
    const file = path.resolve(root, 'public', '.' + decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(path.join(root, 'public') + path.sep) || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
    requests.push(req.url);
    if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await puppeteer.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addScriptTag({ content: buildSync({ stdin: { resolveDir: root, contents: `
      export * as THREE from 'three';
      export { SUNGLASSES_CATALOG } from './src/data/catalog';
      export { loadEyewearCADModel } from './src/utils/cadModelManager';
      export { EyewearRig, eyewearPose, StableEyewearPose } from './src/utils/landmarkEyewear';
      export { createFaceDetector } from './src/utils/faceDetector';
      export { SharedEyewearScene } from './src/shared-ar/EyewearRenderer';
    ` }, bundle: true, write: false, format: 'iife', globalName: 'CatalogTest' }).outputFiles[0].text });
    const result = await page.evaluate(async useUserFixture => {
      const { THREE, SUNGLASSES_CATALOG, loadEyewearCADModel, EyewearRig, createFaceDetector, SharedEyewearScene } = CatalogTest;
      const expected = {
        'prada-symbole': ['obj26_mat3_0', 'obj27_mat3_0'],
        'matsuda-m2026': ['object_14'],
        'rayban-meta': ['obj9_mat2_0', 'obj10_mat2_0'],
      };
      for (const product of SUNGLASSES_CATALOG) if (!(product.id in expected)) expected[product.id] = [];
      const rows = [];
      const detector = await createFaceDetector('IMAGE');
      const image = new Image(); image.src = useUserFixture ? '/test-face.png' : '/models_faces/female_oval.jpg'; await image.decode();
      const landmarks = detector.detect(image).faceLandmarks[0]; detector.close();
      if (!landmarks) throw new Error('Reference face unavailable');
      const triangles = await (await fetch('/tracking/face-triangles.json')).json();
      const skinGeometry = new THREE.BufferGeometry();skinGeometry.setIndex(triangles);
      const skinMaterial = new THREE.MeshBasicMaterial({side:THREE.DoubleSide});
      const skinMesh = new THREE.Mesh(skinGeometry,skinMaterial);skinMesh.updateMatrixWorld(true);
      const ray = new THREE.Raycaster();const point = new THREE.Vector3();
      const canvas = document.createElement('canvas');
      const renderer = new SharedEyewearScene(canvas, triangles); renderer.resize(640, 480, 1);
      const sheet = document.createElement('canvas'); sheet.width = 1280; sheet.height = 80 + 380 * Object.keys(expected).length;
      const ctx = sheet.getContext('2d');ctx.fillStyle='#e8edf4';ctx.fillRect(0,0,sheet.width,sheet.height);
      ctx.fillStyle='#17233e';ctx.font='24px sans-serif';ctx.fillText('Original CAD asset — live fitting at front / nod / side',24,40);
      for (const [id, lensNames] of Object.entries(expected)) {
        const product = SUNGLASSES_CATALOG.find(p => p.id === id);
        if (!product) throw new Error(`Catalog entry missing: ${id}`);
        const model = await loadEyewearCADModel(product, product.variants[0]);
        const meshes = []; model.traverse(m => { if (m.isMesh) meshes.push(m); });
        const names = meshes.map(m => m.name.toLowerCase());
        for (const lens of lensNames) if (!names.includes(lens + '-lens')) throw new Error(`${id}: original lens ${lens} not loaded: ${names}`);
        // A changed browsing category must leave the asset and normalization intact.
        const reclassified = await loadEyewearCADModel({ ...product, category: 'Sport' }, product.variants[0]);
        const other = []; reclassified.traverse(m => { if (m.isMesh && m.name !== 'contact-shadow') other.push(m.geometry); });
        const original = meshes.filter(m => m.name !== 'contact-shadow').map(m => m.geometry);
        if (original.length !== other.length || original.some((g, i) => g.attributes.position.count !== other[i].attributes.position.count || g.attributes.position.array.some((v,j)=>v!==other[i].attributes.position.array[j]))) throw new Error(`${id}: category changed source geometry`);
        const geometryCopies = original.map(g => new Float32Array(g.attributes.position.array));
        renderer.setModel(model, id);
        const row = { id, category: product.category, meshCount: names.length, lenses: names.filter(n => n.includes('lens')), angles: [] };
        for (const [index, angles] of [[0,[0,0]],[1,[.65,0]],[2,[.4,.55]]]) {
          const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(angles[0], angles[1], 0, 'YXZ'));
          const points = landmarks.map(p => {
            const v = new THREE.Vector3((p.x-.5)*image.width, (.5-p.y)*image.height, -p.z*image.width).applyQuaternion(q);
            return { x:.5+v.x/image.width, y:.5-v.y/image.height, z:-v.z/image.width };
          });
          let pose;
          for (let i=0;i<20;i++) pose=renderer.update(points,image.width,image.height,10000+index*2000+i*33);
          renderer.render(10000+index*2000+19*33);
          ctx.drawImage(canvas,index*420,80+rows.length*380,420,315);
          ctx.fillStyle='#17233e';ctx.font='18px sans-serif';ctx.fillText(`${product.name} | pitch ${angles[0]} yaw ${angles[1]}`,index*420+12,420+rows.length*380);
          const rig=renderer.getCurrentRig();
          skinGeometry.setAttribute('position',new THREE.Float32BufferAttribute(pose.surface.flatMap(p=>p.toArray()),3));skinGeometry.computeBoundingSphere();
          const inverse=pose.quaternion.clone().invert();
          let tested=0,penetrating=0,minGap=Infinity,worst=null;
          rig.group.traverse(m=>{
            if(!m.isMesh)return;
            const p=m.geometry.attributes.position;
            for(let i=0;i<p.count;i++) {
              if(Math.abs(p.getX(i))>rig.eyeDistance*.25||p.getZ(i)<rig.hingeDepth)continue;
              point.fromBufferAttribute(p,i).applyMatrix4(m.matrixWorld).sub(pose.bridge).applyQuaternion(inverse).divideScalar(pose.eyeSpan);
              if(Math.abs(point.x)>.22||point.y>0||point.y<-.30)continue;
              ray.set(new THREE.Vector3(point.x,point.y,2),new THREE.Vector3(0,0,-1));
              const hit=ray.intersectObject(skinMesh,false)[0];if(!hit)continue;
              const gap=point.z-hit.point.z;if(gap<minGap){minGap=gap;worst={mesh:m.name,point:point.toArray(),model:[p.getX(i),p.getY(i),p.getZ(i)],skin:hit.point.toArray()};}tested++;
              if(gap<-.005)penetrating++;
            }
          });
          row.angles.push({pitch:angles[0],yaw:angles[1],clearanceRatio:rig.clearanceRatio,scale:renderer.root.scale.x,tested,penetrating,minGapMm:minGap===Infinity?null:minGap*63,worst});
          if (!Number.isFinite(renderer.root.scale.x)) throw new Error('Invalid fitted scale');
        }
        if (original.some((g,i)=>g.attributes.position.array.some((value,j)=>value!==geometryCopies[i][j]))) throw new Error('Fitting mutated original CAD geometry');
        rows.push(row);
      }
      renderer.dispose();
      return { rows, sheet: sheet.toDataURL('image/png') };
    }, !!process.argv[2]);
    for (const asset of ['prada_silver.glb','matsuda.glb','ray-ban_new.glb']) assert(requests.some(url=>url.endsWith(asset)), `Original ${asset} was never requested`);
    fs.mkdirSync('scratch/catalog-fit', { recursive: true });
    fs.writeFileSync('scratch/catalog-fit/comparison.png', Buffer.from(result.sheet.split(',')[1], 'base64'));
    fs.writeFileSync('scratch/catalog-fit/metrics.json', JSON.stringify(result.rows, null, 2));
    for(const row of result.rows)for(const angle of row.angles){assert(angle.tested>0,`No contact coverage: ${row.id}`);assert.equal(angle.penetrating,0,`${row.id} intersects nose at pitch ${angle.pitch}, yaw ${angle.yaw}: ${angle.minGapMm} mm`);}
    console.log(JSON.stringify(result.rows, null, 2));
    console.log(`PASS: ${result.rows.length} catalog models, category-independent geometry, ${result.rows.length*3} head angles, no source geometry mutations.`);
    // A named asset failure must be visible, not substitute an unrelated frame.
    const failure = await browser.newPage();await failure.setRequestInterception(true);
    failure.on('request', req => req.url().endsWith('prada_silver.glb') ? req.respond({status:503,body:'unavailable'}) : req.continue());
    await failure.goto(`http://127.0.0.1:${server.address().port}`);
    await failure.addScriptTag({ content: buildSync({stdin:{resolveDir:root,contents:`export { SUNGLASSES_CATALOG } from './src/data/catalog'; export {loadEyewearCADModel} from './src/utils/cadModelManager';`},bundle:true,write:false,format:'iife',globalName:'FailureTest'}).outputFiles[0].text });
    const message = await failure.evaluate(async()=>{const p=FailureTest.SUNGLASSES_CATALOG.find(p=>p.id==='prada-symbole');try{await FailureTest.loadEyewearCADModel(p,p.variants[0]);return null;}catch(e){return e.message;}});
    assert(message?.includes('original model'), 'Asset failure silently substituted a different design');
    console.log('PASS: unavailable CAD asset rejects without generic substitution.');
  } finally { await browser?.close();server.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
