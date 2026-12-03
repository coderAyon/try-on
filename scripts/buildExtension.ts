import { build } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import { createHash } from 'node:crypto';

const rootDir = process.cwd();
const extDir = path.resolve(rootDir, 'extension');
const outDir = path.resolve(extDir, 'dist');

async function buildAll() {
  console.log('🚀 Building Lumen Anywhere Extension (Manifest V3)...');
  const modelRoot = path.resolve(rootDir, 'public/vision/models');
  for (const entry of fs.readdirSync(modelRoot, { withFileTypes: true }).filter(item => item.isDirectory())) {
    const modelDir = path.join(modelRoot, entry.name);
    const sourcePath = path.join(modelDir, 'SOURCE.json');
    if (!fs.existsSync(sourcePath)) continue;
    const modelSource = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
    for (const [file, hash] of Object.entries(modelSource.sha256)) {
      const actual = createHash('sha256').update(fs.readFileSync(path.join(modelDir, file))).digest('hex');
      if (actual !== hash) throw new Error(`${entry.name} model checksum failed: ${file}. Run npm run prepare:optical-model.`);
    }
  }

  // Ensure clean dist directory
  if (fs.existsSync(outDir)) {
    if (!outDir.startsWith(extDir + path.sep)) throw new Error('Invalid extension output directory');
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  // The tracker document owns its WASM execution; shop pages never load scripts.
  await build({
    configFile: false,
    root: path.resolve(extDir, 'src/tracker'),
    base: './',
    worker: { format: 'es' },
    build: { outDir: path.resolve(outDir, 'tracker'), emptyOutDir: true },
  });
  fs.cpSync(path.resolve(rootDir, 'public/vision/models'), path.resolve(outDir, 'vision/models'), { recursive: true });
  const runtime = path.resolve(rootDir, 'node_modules/onnxruntime-web/dist');
  const wasmOutput = path.resolve(outDir, 'vision/wasm');
  fs.mkdirSync(wasmOutput, { recursive: true });
  for (const file of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
    fs.copyFileSync(path.join(runtime,file),path.join(wasmOutput,file));
  }
  fs.cpSync(path.resolve(rootDir,'public/vision/licenses'),path.resolve(outDir,'vision/licenses'),{recursive:true});
  fs.cpSync(path.resolve(rootDir, 'public/tracking/wasm'), path.resolve(outDir, 'tracking/wasm'), { recursive: true });
  fs.copyFileSync(path.resolve(rootDir, 'public/tracking/face_landmarker.task'), path.resolve(outDir, 'tracking/face_landmarker.task'));
  fs.copyFileSync(path.resolve(rootDir, 'public/tracking/face-triangles.json'), path.resolve(outDir, 'tracking/face-triangles.json'));
  fs.copyFileSync(path.resolve(rootDir, 'public/models/ray-ban_new.glb'), path.resolve(outDir, 'tracking/validation-frame.glb'));
  for (const file of ['LICENSE.txt', 'SOURCE.md']) {
    fs.copyFileSync(path.resolve(rootDir, 'public/tracking', file), path.resolve(outDir, 'tracking', file));
  }

  // 1. Build Popup (React App)
  console.log('📦 Building Popup UI...');
  await build({
    root: path.resolve(extDir, 'src/popup'),
    plugins: [react()],
    base: './',
    css: {
      postcss: path.resolve(rootDir, 'postcss.config.js'),
    },
    build: {
      outDir: path.resolve(outDir, 'popup'),
      emptyOutDir: true,
      rollupOptions: {
        input: path.resolve(extDir, 'src/popup/index.html'),
      },
    },
  });

  // 2. Build Content Script (Standalone JS bundle)
  console.log('📦 Building Content Script...');
  await build({
    root: extDir,
    build: {
      outDir: path.resolve(outDir, 'content'),
      emptyOutDir: false,
      lib: {
        entry: path.resolve(extDir, 'src/content/content-script.ts'),
        name: 'LumenContentScript',
        formats: ['iife'],
        fileName: () => 'content-script.js',
      },
    },
  });

  // Copy Content Script CSS
  const contentCssSrc = path.resolve(extDir, 'src/content/overlay.css');
  const contentCssDest = path.resolve(outDir, 'content/overlay.css');
  fs.copyFileSync(contentCssSrc, contentCssDest);

  // 3. Build Background Service Worker (ES Module for MV3)
  console.log('📦 Building Background Service Worker...');
  await build({
    root: extDir,
    build: {
      outDir: path.resolve(outDir, 'background'),
      emptyOutDir: false,
      lib: {
        entry: path.resolve(extDir, 'src/background/service-worker.ts'),
        formats: ['es'],
        fileName: () => 'service-worker.js',
      },
    },
  });

  console.log('✨ Lumen Anywhere Extension built successfully in extension/dist!');
}

buildAll().catch((err) => {
  console.error('❌ Build failed:', err);
  process.exit(1);
});
