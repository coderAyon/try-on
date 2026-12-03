import assert from 'node:assert/strict';
import { traceAlphaSilhouette } from '../src/shared-ar/alphaSilhouette';

const width = 200, height = 100;
const alpha = new Uint8Array(width * height);
const fill = (x0: number, y0: number, x1: number, y1: number) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) alpha[y * width + x] = 255;
};
// One connected front with a bridge and two truly transparent lens apertures.
fill(18, 22, 92, 78); fill(108, 22, 182, 78); fill(87, 42, 113, 54);
fill(18, 22, 30, 30); fill(80, 22, 92, 30); fill(18, 70, 92, 78);
fill(108, 22, 120, 30); fill(170, 22, 182, 30); fill(108, 70, 182, 78);
// Clear the inner lens zones after drawing the surrounding rims.
for (let y = 32; y < 68; y++) for (let x = 31; x < 79; x++) alpha[y * width + x] = 0;
for (let y = 32; y < 68; y++) for (let x = 121; x < 169; x++) alpha[y * width + x] = 0;

const silhouette = traceAlphaSilhouette(alpha, width, height);
assert(silhouette, 'an isolated eyewear silhouette should produce a front contour');
assert(silhouette.outline.length >= 8, 'outer contour retains meaningful shape corners');
assert.equal(silhouette.holes.length, 2, 'the two lens apertures stay separate from the rim volume');
assert(silhouette.outline.every(p => p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height));
assert(silhouette.holes.every(hole => hole.length >= 4));
console.log('PASS: alpha contour preserves one connected eyewear front and both lens openings');
