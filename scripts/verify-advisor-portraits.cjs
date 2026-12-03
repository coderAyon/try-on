const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { buildSync } = require('esbuild');
const puppeteer = require('puppeteer');
const assert = require('node:assert/strict');

(async () => {
  const root = process.cwd();
  const server = http.createServer((req, res) => {
    if (req.url === '/') return res.end('<body></body>');
    const file = path.resolve(root, 'public', '.' + decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(path.join(root, 'public') + path.sep) || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
    if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const bundle = buildSync({stdin:{resolveDir:root,contents:`export {createFaceDetector} from './src/utils/faceDetector'; export {FaceMeasurementSampler,suggestFrames} from './src/utils/faceFitAdvisor'; export {eyewearPose} from './src/utils/landmarkEyewear'; export {SUNGLASSES_CATALOG} from './src/data/catalog'; export * as THREE from 'three';`},bundle:true,write:false,format:'iife',globalName:'AdvisorTest'}).outputFiles[0].text;
    await page.addScriptTag({content:bundle});
    const rows = await page.evaluate(async () => {
      const {createFaceDetector, FaceMeasurementSampler, suggestFrames, eyewearPose, SUNGLASSES_CATALOG, THREE} = AdvisorTest;
      const detector = await createFaceDetector('IMAGE'); const sampler = new FaceMeasurementSampler();
      const rows = [];
      for (const name of ['female_oval.jpg', 'male_square.jpg']) {
        const image = new Image(); image.src = '/models_faces/' + name; await image.decode();
        const points = detector.detect(image).faceLandmarks[0]; if (!points) throw new Error('Face not detected: ' + name);
        const pose = eyewearPose(points,image.width,image.height);
        const measurements = sampler.add(points,image.width,image.height);
        const result = measurements && suggestFrames(measurements,SUNGLASSES_CATALOG);
        rows.push({name, measurements, angles:new THREE.Euler().setFromQuaternion(pose.quaternion,'YXZ').toArray(), ranked:result?.frames.map(f=>f.product.id)});
      }
      detector.close(); return rows;
    });
    fs.mkdirSync('scratch/advisor', {recursive:true});
    fs.writeFileSync('scratch/advisor/portraits.json', JSON.stringify(rows,null,2));
    assert(rows.every(row => row.measurements), 'Frontal portrait rejected by analysis quality gate');
    assert.notEqual(rows[0].measurements.shape, rows[1].measurements.shape, 'Measured broad/narrow jaws collapsed to one label');
    assert.notDeepEqual(rows[0].ranked, rows[1].ranked, 'Different measured proportions returned identical recommendations');
    console.log(JSON.stringify(rows,null,2));
    console.log('Actual detector portrait diagnostics; filenames are not validated shape labels.');
  } finally { await browser?.close(); server.close(); }
})().catch(e => { console.error(e);process.exitCode=1; });
