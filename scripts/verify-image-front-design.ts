import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildParametricEyewear3D } from '../src/shared-ar/ParametricEyewearBuilder';
import { EyewearRig } from '../src/utils/landmarkEyewear';

// A real canvas is supplied in production. CanvasTexture preserves that exact
// processed RGBA source; the tessellated surface only bends it for face fit.
const source = { width: 400, height: 180 } as HTMLCanvasElement;
const model = buildParametricEyewear3D({
  canvas: source,
  geometry: { bridge: { x: 200, y: 72 }, opticalPupilY: 72, frontWidth: 400, lensSpan: 220, templesEstimated: true },
  id: 'shape-preservation-fixture',
});
const front = model.getObjectByName('custom-frame-front') as THREE.Mesh;
assert(front, 'image-derived front surface is present');
assert(front.material instanceof THREE.MeshPhysicalMaterial, 'front surface uses physical lighting instead of unlit image compositing');
assert(front.material.map instanceof THREE.CanvasTexture);
assert.equal(front.material.map.image, source, 'selected frame pixels and alpha are retained');
assert.equal(model.userData.reconstruction.quality, 'source-front-normalized');
assert(front.geometry instanceof THREE.PlaneGeometry);
assert(front.geometry.getAttribute('position').count > 1000, 'front is a curved 3D mesh, not a flat 2D overlay');
const z = front.geometry.getAttribute('position');
assert(Math.max(...Array.from(z.array).filter((_, i) => i % 3 === 2)) - Math.min(...Array.from(z.array).filter((_, i) => i % 3 === 2)) > .1,
  'surface has face-wrap curvature');
const rig = new EyewearRig(model, 'shape-preservation-fixture');
assert(rig.frontWidth > 8 && Math.abs(rig.eyeDistance - 4.84) < .01,
  'shared face fitting uses the source image lens spacing');
assert(model.getObjectByName('temple-left') && model.getObjectByName('temple-right'),
  'estimated rear arms are separate 3D temples, not pixels pasted on the front mesh');
assert(model.getObjectByName('hinge-left') && model.getObjectByName('hinge-right'),
  'hinges are explicit geometry in the fitted model');
assert.equal(model.userData.reconstruction.temples, 'procedurally-estimated-and-face-fitted');
rig.dispose();

// Reliable alpha from an isolated transparent source should become real rim
// volume while retaining the source texture as the visible front surface.
const width = 200, height = 100;
const pixels = new Uint8ClampedArray(width * height * 4);
const opaqueRect = (x0: number, y0: number, x1: number, y1: number) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) pixels[(y * width + x) * 4 + 3] = 255;
};
opaqueRect(18, 22, 92, 78); opaqueRect(108, 22, 182, 78); opaqueRect(87, 42, 113, 54);
opaqueRect(94, 2, 99, 7); // Detached source-image scrap must not float above the face.
for (let y = 32; y < 68; y++) for (let x = 31; x < 79; x++) pixels[(y * width + x) * 4 + 3] = 0;
for (let y = 32; y < 68; y++) for (let x = 121; x < 169; x++) pixels[(y * width + x) * 4 + 3] = 0;
const alphaContext = { getImageData: () => ({ data: pixels }) };
const isolatedSource = {
  width, height,
  getContext: () => alphaContext,
} as unknown as HTMLCanvasElement;
const volumetric = buildParametricEyewear3D({
  canvas: isolatedSource,
  geometry: {
    bridge: { x: width / 2, y: 50 }, opticalPupilY: 50,
    frontWidth: width, lensSpan: 110, surfaceMaskReliable: true, templesEstimated: true,
  },
  frameColor: '#262321',
});
const shell = volumetric.getObjectByName('custom-frame-volume') as THREE.Mesh;
assert(shell, 'reliable source alpha produces a fitted 3D front-volume mesh');
assert(shell.geometry instanceof THREE.ExtrudeGeometry, 'rim shell uses real extruded contour geometry');
assert.equal(shell.userData.holeCount, 2, 'extruded frame keeps both lens openings open');
assert(volumetric.getObjectByName('custom-frame-front'), 'exact source design remains the visible front layer');
const contourFront = volumetric.getObjectByName('custom-frame-front') as THREE.Mesh;
assert(!(contourFront.geometry instanceof THREE.PlaneGeometry), 'isolated image uses actual contour triangulation, not an image rectangle');
const frontBox = new THREE.Box3().setFromObject(contourFront);
assert(frontBox.max.x < 3.8 && frontBox.min.x > -3.8, 'transparent image margins cannot inflate front fitting bounds');
const contourUv = contourFront.geometry.getAttribute('uv');
assert(contourUv && [...contourUv.array].every(Number.isFinite), 'contour geometry preserves source texture coordinates');
const scrapRay = new THREE.Raycaster(new THREE.Vector3(-.15, 1.98, 10), new THREE.Vector3(0, 0, -1));
contourFront.updateMatrixWorld(true);
assert.equal(scrapRay.intersectObject(contourFront).length, 0, 'detached image scraps have no front mesh geometry');
for (const side of [-1, 1]) {
  const hinge = volumetric.getObjectByName(side < 0 ? 'hinge-left' : 'hinge-right')!;
  assert(Math.abs(hinge.position.x - side * 3.608) < .16, 'hinges seat on measured outer rim, not padded canvas bounds');
  const temple = volumetric.getObjectByName(side < 0 ? 'temple-left' : 'temple-right') as THREE.Mesh;
  const first = new THREE.Vector3().fromBufferAttribute(temple.geometry.getAttribute('position'), 0);
  assert(first.distanceTo(hinge.position) < .22, 'generated temples connect to hinges without a floating gap');
}
const shellPositions = shell.geometry.getAttribute('position');
assert(Math.max(...Array.from(shellPositions.array).filter((_, i) => i % 3 === 2)) < -.015,
  'beveled shell remains behind the exact source pixels so it cannot repaint the original design');
assert.equal(volumetric.userData.reconstruction.shell, 'alpha-contour-extrusion-with-estimated-depth');
const volumetricRig = new EyewearRig(volumetric, 'alpha-rim-fixture');
assert(volumetricRig.frontWidth > 7 && volumetricRig.frontWidth < 9,
  'shared face rig includes the extruded shell in front bounds without mistaking it for a temple');
volumetricRig.dispose();
volumetric.traverse(object => {
  if (object instanceof THREE.Mesh && object.material instanceof THREE.Material) object.material.dispose();
  if (object instanceof THREE.Mesh) object.geometry.dispose();
});
console.log('PASS: source pixels remain intact over curved PBR front; alpha contours create a beveled 3D rim with open lenses and fitted temples');

// Canvas padding is an image-storage detail, not a different physical frame.
for (const paddedWidth of [400, 800, 1600]) {
  const padded = buildParametricEyewear3D({canvas: {width:paddedWidth,height:180} as HTMLCanvasElement,
    geometry:{bridge:{x:paddedWidth/2,y:72},opticalPupilY:72,frontWidth:paddedWidth,lensSpan:220}});
  const fitted = new EyewearRig(padded,'padding-invariance');
  assert(Math.abs(fitted.eyeDistance / (220*8.8/paddedWidth)-1)<.001,
    'image padding must not clamp measured optical spacing and change live face scale');
  fitted.dispose();
}
