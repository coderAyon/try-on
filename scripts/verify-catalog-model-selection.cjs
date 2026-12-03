const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

(async () => {
  const root = process.cwd();
  let blockedPath = '';
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    if (pathname === '/') return res.end('<body></body>');
    if (pathname === blockedPath) { res.statusCode = 503; return res.end('Test asset failure'); }
    const file = path.resolve(root, 'public', '.' + pathname);
    if (!file.startsWith(path.join(root, 'public') + path.sep) || !fs.existsSync(file)) {
      res.statusCode = 404; return res.end();
    }
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const bundle = buildSync({
    stdin: { contents: `export * as THREE from 'three';
      export { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
      export { loadEyewearCADModel } from './src/utils/cadModelManager';
      export { SUNGLASSES_CATALOG } from './src/data/catalog';`, resolveDir: root },
    bundle: true, write: false, format: 'iife', globalName: 'ModelSelection',
  }).outputFiles[0].text;
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    const page = await browser.newPage();
    await page.goto(base);
    await page.addScriptTag({ content: bundle });
    const rows = await page.evaluate(async () => {
      const { THREE, GLTFLoader, loadEyewearCADModel, SUNGLASSES_CATALOG } = ModelSelection;
      const expected = [
        ['matsuda-m2026', '/models/matsuda.glb', ['object_14']],
        ['prada-symbole', '/models/prada_silver.glb', ['obj26_mat3_0', 'obj27_mat3_0', 'obj28_mat4_0']],
        ['rayban-meta', '/models/ray-ban_new.glb', ['obj9_mat2_0', 'obj10_mat2_0', 'obj11_mat3_0', 'obj12_mat4_0']],
        ['rayban-aviator-classic', '/models/aviator/premium_sunglasses.glb', null],
      ];
      function fingerprint(model) {
        const meshes = [];
        model.traverse(mesh => {
          if (!mesh.isMesh || mesh.name === 'contact-shadow') return;
          // Hash every position/index byte. Normalization is a transform only;
          // asset selection must preserve all original geometry buffers.
          let hash = 2166136261;
          for (const attribute of [mesh.geometry.attributes.position, mesh.geometry.index].filter(Boolean)) {
            const bytes = new Uint8Array(attribute.array.buffer, attribute.array.byteOffset, attribute.array.byteLength);
            for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
          }
          meshes.push([mesh.name.replace(/-lens$/, '').toLowerCase(), mesh.geometry.attributes.position.count, mesh.geometry.index?.count ?? 0, hash]);
        });
        return JSON.stringify(meshes.sort((a, b) => a[0].localeCompare(b[0])));
      }
      const results = [];
      for (const [id, asset, expectedLenses] of expected) {
        const product = SUNGLASSES_CATALOG.find(p => p.id === id);
        const source = (await new GLTFLoader().loadAsync(asset)).scene;
        const sourceFingerprint = fingerprint(source);
        for (const category of [product.category, 'Round', 'Square', 'Wayfarer']) {
          const loaded = await loadEyewearCADModel({ ...product, category }, product.variants[0]);
          const lenses = [];
          const lensBounds = new THREE.Box3();
          loaded.traverse(mesh => {
            if (mesh.isMesh && mesh.userData.eyewearLens) {
              lenses.push(mesh.name.replace(/-lens$/, '').toLowerCase());
              lensBounds.union(new THREE.Box3().setFromObject(mesh));
            }
          });
          results.push({ id, category, asset, sameGeometry: fingerprint(loaded) === sourceFingerprint,
            lenses: lenses.sort(), expectedLenses: expectedLenses?.sort(),
            lensCenter: lensBounds.isEmpty() ? null : lensBounds.getCenter(new THREE.Vector3()).toArray() });
        }
      }
      // An explicit descriptor overrides the built-in ID and its style label.
      const original = SUNGLASSES_CATALOG.find(p => p.id === 'matsuda-m2026');
      const override = await loadEyewearCADModel({ ...original,
        model: { path: '/models/prada_silver.glb', lensMeshes: expected[1][2] } }, original.variants[0]);
      results.push({ id: 'explicit-descriptor', matches: !!override.getObjectByName('obj26_mat3_0-lens') });
      return results;
    });
    for (const row of rows) {
      if (row.id === 'explicit-descriptor') { assert.ok(row.matches, 'Explicit descriptor must override built-in asset'); continue; }
      assert.ok(row.sameGeometry, `${row.id}/${row.category}: substituted or modified source geometry`);
      if (row.expectedLenses) assert.deepEqual(row.lenses, row.expectedLenses, `${row.id}/${row.category}: incorrect lens materials`);
      assert.ok(row.lensCenter && row.lensCenter.every(n => Math.abs(n) < 0.001), `${row.id}/${row.category}: lens origin is not centered`);
    }
    const cold = await browser.newPage();
    await cold.goto(base);
    await cold.addScriptTag({ content: bundle });
    blockedPath = '/models/matsuda.glb';
    const failure = await cold.evaluate(async () => {
      const { loadEyewearCADModel, SUNGLASSES_CATALOG } = ModelSelection;
      const product = SUNGLASSES_CATALOG.find(p => p.id === 'matsuda-m2026');
      try { await loadEyewearCADModel(product, product.variants[0]); return false; } catch { return true; }
    });
    assert.ok(failure, 'A missing named CAD asset must reject, never substitute another design');
    blockedPath = '';
    const retried = await cold.evaluate(async () => {
      const { loadEyewearCADModel, SUNGLASSES_CATALOG } = ModelSelection;
      const product = SUNGLASSES_CATALOG.find(p => p.id === 'matsuda-m2026');
      const model = await loadEyewearCADModel(product, product.variants[0]);
      return !!model.getObjectByName('Object_14-lens');
    });
    assert.ok(retried, 'Failed assets must remain retryable');
    console.log(JSON.stringify(rows, null, 2));
    console.log('Passed: 16 original-geometry/category checks, explicit model override, asset failure and retry.');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
