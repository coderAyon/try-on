import assert from 'node:assert/strict';
import { scoreFaceArchetypes, suggestFrames, FaceMeasurementSampler } from '../src/utils/faceFitAdvisor';
import { SUNGLASSES_CATALOG } from '../src/data/catalog';
import * as THREE from 'three';
import { eyewearPose } from '../src/utils/landmarkEyewear';

// Recorded actual MediaPipe outputs, not hand-authored prototype coordinates.
// These test the terminal-chin scale mismatch and sensitivity to a broad jaw;
// portrait filenames are not used as classifier labels or training data.
const narrowJaw = { heightToWidth:1.2342015, jawToCheek:.8113505, foreheadToCheek:.8203706, foreheadToJaw:1.0111174, chinToJaw:.2109736 };
const broadJaw = { heightToWidth:1.2839721, jawToCheek:.8710118, foreheadToCheek:.7827666, foreheadToJaw:.8986865, chinToJaw:.2255188 };
assert.notEqual(scoreFaceArchetypes(narrowJaw).shape, scoreFaceArchetypes(broadJaw).shape,
  'Broad jaw is suppressed by a chin-width prototype measured at a different anatomical level');

const measurements = (cheekToEye: number) => ({...narrowJaw, ...scoreFaceArchetypes(narrowJaw), cheekToEye, samples:12, measuredAt:1000});
const a = suggestFrames(measurements(1.9),SUNGLASSES_CATALOG);
const b = suggestFrames(measurements(2.5),SUNGLASSES_CATALOG);
assert.equal(a.shape,b.shape,'Same facial contour need not receive a different shape label');
assert.notDeepEqual(a.frames.map(f=>f.product.id),b.frames.map(f=>f.product.id),
  'Ranking ignores measured width differences within the same shape');

// A near-frontal head can have positive pitch from forehead/chin depth. Reject
// genuine profile views, not ordinary frontal anatomy; missing landmarks fail.
const sampler = new FaceMeasurementSampler();
assert.equal(sampler.add([],640,480),undefined);
const points=Array.from({length:468},()=>({x:.5,y:.5,z:0}));
for(const [i,x,y] of [[10,.5,.2],[152,.5,.8],[234,.25,.5],[454,.75,.5],[33,.35,.4],[133,.45,.4],[263,.65,.4],[362,.55,.4],[172,.29,.68],[397,.71,.68],[132,.29,.6],[361,.71,.6],[103,.29,.3],[332,.71,.3],[127,.29,.4],[356,.71,.4],[148,.46,.76],[377,.54,.76]])points[i]={x,y,z:0};
const pose=eyewearPose(points,640,480)!;
assert(sampler.add(points,640,480,pose),'Frontal measurement unexpectedly unavailable');
assert.equal(sampler.add(points,640,480,{...pose,quaternion:new THREE.Quaternion().setFromEuler(new THREE.Euler(0,.7,0))}),undefined);
assert.equal(sampler.issue,'turn-forward');
assert.equal(sampler.current(),undefined,'Invalid frame reused prior face measurements');
const mouth=points.map(p=>({...p}));mouth[13].y=.5;mouth[14].y=.6;
assert.equal(sampler.add(mouth,640,480),undefined);assert.equal(sampler.issue,'relax-mouth');
console.log('PASS measured chin geometry, distinct real proportion profiles, within-shape width ranking and missing-face rejection.');
