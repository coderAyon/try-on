# Lumen Anywhere browser extension

Current build: **1.3.8**. Supports Chrome and Microsoft Edge.

## Build and load

Run these commands from the project root:

```bash
npm install
npm run prepare:optical-model
npm run build:extension
```

The optical model installer is needed only when the pinned local weights are
missing. It downloads the weights and verifies their checksums. The extension
build bundles the models, WASM runtime and required licenses.

1. Open `chrome://extensions` or `edge://extensions`.
2. Enable Developer mode and choose **Load unpacked**.
3. Select this project's `extension` folder, which contains `manifest.json`.
4. After rebuilding, reload the extension and refresh the shopping tab.
5. The mirror header should display **1.3.8**.

Create a distributable archive with `npm run package:extension`. The existing
unpacked extension can run without the local web app server.

## Try on a frame

Hover over a detected sunglasses image and choose **Try This Frame**, or use
the image's right-click menu. Allow camera access when prompted. The mirror
provides frame size, nose position, reset and snapshot controls.

If permission or tracking becomes stale after an extension reload, refresh the
shopping tab. Check camera access in the browser and Windows settings if the
camera cannot start. Camera streams stop when the mirror closes.

## Image processing and fitting

The extension selects the displayed product image, prefers available original
resolution, removes supported backgrounds and normalizes source roll and
perspective when reliable. Local optical segmentation refines lens openings
while retaining measured exterior rims, source textures and optical anchors.
The reconstructed front has curved lenses, beveled rims and estimated arms.

Bundled face landmarks drive shared fitting, nasal and arm contact, depth
occlusion and motion filtering. Camera tracking follows decoded video frames
with one inference in flight. Camera frames stay in the browser. Hover over the
fit badge to inspect the actual processing path and source resolution.

Preparation may take up to one minute. One photograph does not fully reveal
hidden arm geometry, materials or dimensions; severe perspective, background
ambiguity and overlapping photographed arms can still limit the result.

## Source layout

- `src/background/`: extension messages, image acquisition and context menu.
- `src/content/`: image scanning, hover controls, mirror and camera composition.
- `src/tracker/`: extension-owned detector and shared WebGL renderer.
- `src/utils/`: source extraction, product cutout and frame preparation.
- `src/vision/`: local optical segmentation worker and model integration.
- `src/popup/`: extension popup.
- `dist/`: generated bundles, tracker resources and local AI weights.

The renderer and fitting modules are shared with the web app under
`../src/shared-ar/` and `../src/utils/`.

## Regression checks

Run from the project root after building the extension:

```bash
node scripts/verify-extension-mirror.cjs
node scripts/verify-extension-hover-click.cjs
node scripts/verify-real-image-rendering.cjs
node scripts/verify-extension-camera-lifecycle.cjs
node scripts/verify-image-rim-render.cjs
npx tsx scripts/verify-pose-motion-continuity.ts
```

Retained verification scripts cover camera lifecycle, source fidelity, fitting,
model identity and rendering. Generated screenshots, reports and logs belong in
ignored `scratch/`, which can be emptied after verification. Browser checks use
controlled inputs; they do not replace physical webcam testing.
