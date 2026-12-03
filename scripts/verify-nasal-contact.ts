import assert from 'node:assert/strict';
import * as THREE from 'three';
import { EyewearRig, eyewearPose, trimTryOnTempleTips } from '../src/utils/landmarkEyewear';
import { NasalContactSurface } from '../src/utils/nasalContact';
import { placeEyewear } from '../src/shared-ar/EyewearFittingEngine';

// Transparent photo triangles must not become solid collision surfaces when
// the AR copy is trimmed or cloned. A real solid surface still constrains fit.
const alphaSurface = new THREE.PlaneGeometry(.2, .2);
alphaSurface.translate(0, -.1, 0);
alphaSurface.userData.nasalContact = false;
const skin = Array.from({ length: 468 }, () => new THREE.Vector3(2, 2, -2));
skin[168].set(0, 0, .1); skin[6].set(0, -.3, .1);
skin[351].set(.2, -.3, .1); skin[122].set(-.2, -.3, .1);
for (const cutoff of [-1, .01]) {
  const copy = trimTryOnTempleTips(alphaSurface, [cutoff, cutoff]);
  assert.equal(copy.userData.nasalContact, false, 'Clipping lost the alpha-surface contact exclusion');
  assert.equal(new NasalContactSurface([copy], 1, -1).clearance(skin, new THREE.Vector3(), 1, 1), 0);
  copy.dispose();
}
const solid = alphaSurface.clone(); solid.userData.nasalContact = true;
assert(new NasalContactSurface([solid], 1, -1).clearance(skin, new THREE.Vector3(), 1, 1) > .1,
  'Solid frame material must still constrain the nasal fit');
alphaSurface.dispose(); solid.dispose();

// A continuous nasal slope, not isolated landmark points. The narrow bridge
// can cross a face triangle without crossing any of its vertices.
function face(yaw: number, pitch: number, roll: number, span: number) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
  const surface = Array.from({ length: 468 }, () => new THREE.Vector3(2, 2, -2));
  surface[168].set(0, 0, 0);
  surface[6].set(0, -.30, .15);
  surface[351].set(.20, -.30, .15);
  surface[122].set(-.20, -.30, .15);
  const bridge = new THREE.Vector3(0, 0, 25);
  const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const yAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const zAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  return {
    bridge, position: new THREE.Vector3(0, -.24 * span, .012 * span).applyQuaternion(q).add(bridge),
    quaternion: q, xAxis, yAxis, zAxis, eyeSpan: span, eyeLift: .06 * span,
    faceWidth: span * 2.2, isFrontal: true, surface,
    leftTemple: new THREE.Vector3(-span * 1.05, 0, -span * .5).applyQuaternion(q).add(bridge),
    rightTemple: new THREE.Vector3(span * 1.05, 0, -span * .5).applyQuaternion(q).add(bridge),
  } as NonNullable<ReturnType<typeof eyewearPose>>;
}

function frame(style: number) {
  const g = new THREE.Group(); g.userData.bridgeExpansion = 0;
  const material = new THREE.MeshPhysicalMaterial({ color: '#b7a767', roughness: .16, metalness: .8 });
  for (const side of [-1, 1]) {
    const lens = new THREE.Mesh(new THREE.BoxGeometry(2.8, 2.1, .08), material);
    lens.position.set(side * 2.2, 0, 0); lens.name = 'lens'; g.add(lens);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(.12, .12, 5), material);
    arm.position.set(side * 3.8, .5, -2.5); arm.name = 'temple'; g.add(arm);
  }
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-.8, .4, -.10), new THREE.Vector3(0, .45 + style * .06, -.12), new THREE.Vector3(.8, .4, -.10),
  ]);
  const bridge = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, .035 + style * .025, 8, false), material);
  bridge.name = 'frame-metal'; g.add(bridge);
  return g;
}

let cases = 0, worstGap = Infinity;
for (const style of [0, 1, 2]) {
  const model = frame(style);
  const source = model.children.map(m => Array.from((m as THREE.Mesh).geometry.attributes.position.array));
  const materials = model.children.map(m => (m as THREE.Mesh).material);
  const rig = new EyewearRig(model);
  const root = new THREE.Group(); root.add(rig.group);
  const front = rig.group.children.find(m => m.name === 'frame-metal') as THREE.Mesh;
  const baseline = Array.from(front.geometry.attributes.position.array);
  for (const span of [80, 130, 200]) for (const yaw of [-.65, 0, .65]) for (const pitch of [-.7, 0, .7]) {
    rig.resetFitRatio();
    const pose = face(yaw, pitch, .22, span);
    placeEyewear(root, rig, pose, 1000);
    const inverse = pose.quaternion.clone().invert();
    const p = front.geometry.attributes.position;
    let samples = 0;
    for (let i = 0; i < p.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(front.matrixWorld)
        .sub(pose.bridge).applyQuaternion(inverse).divideScalar(span);
      // Analytic height of the triangular nose slope: z=-y/2.
      if (v.y >= 0 || v.y < -.3 || Math.abs(v.x) > -v.y * 2 / 3) continue;
      const gap = v.z + v.y / 2;
      worstGap = Math.min(worstGap, gap); samples++;
      assert(gap > .003, `Bridge penetrates nose: style ${style}, yaw ${yaw}, pitch ${pitch}, clearance ${gap * 63} mm`);
    }
    assert(samples > 20, `Contact oracle must sample the actual bridge: style=${style} span=${span} yaw=${yaw} pitch=${pitch} samples=${samples}`);
    assert.deepEqual(Array.from(front.geometry.attributes.position.array), baseline, 'Contact fitting must not reshape bridge');
    assert(root.position.distanceTo(pose.position) < span * .14, 'Bridge correction detached frame from nasal seat');
    cases++;
  }
  model.children.forEach((m, i) => {
    assert.deepEqual(Array.from((m as THREE.Mesh).geometry.attributes.position.array), source[i], 'Source geometry changed');
    assert.equal((m as THREE.Mesh).material, materials[i], 'Source material changed');
  });
  rig.dispose();
}
console.log(`PASS: ${cases} bridge/pose/distance cases; minimum nasal gap ${(worstGap * 63).toFixed(3)} mm; rigid bridge and source materials preserved.`);

// Manual controls change the requested seat, then collision must be evaluated
// at that seat. Applying a depth offset after collision pushes the bridge back
// through the nose; x/y offsets can move it onto a different nasal triangle.
const calibratedRig = new EyewearRig(frame(1));
const calibratedRoot = new THREE.Group(); calibratedRoot.add(calibratedRig.group);
const calibratedBridge = calibratedRig.group.children.find(m => m.name === 'frame-metal') as THREE.Mesh;
let calibratedCases = 0;
for (const yaw of [-.6, 0, .6]) for (const pitch of [-.6, 0, .6]) {
  for (const fit of [
    { depthOffsetMm: -3 },
    { horizontalOffsetMm: 1, verticalOffsetMm: -1, depthOffsetMm: -2 },
    { horizontalOffsetMm: -1, verticalOffsetMm: 1, depthOffsetMm: -2 },
  ]) {
    const pose = face(yaw, pitch, .1, 130);
    calibratedRig.resetFitRatio();
    placeEyewear(calibratedRoot, calibratedRig, pose, 1000, fit);
    const inverse = pose.quaternion.clone().invert(), p = calibratedBridge.geometry.attributes.position;
    let count = 0;
    for (let i = 0; i < p.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(calibratedBridge.matrixWorld)
        .sub(pose.bridge).applyQuaternion(inverse).divideScalar(pose.eyeSpan);
      if (v.y >= 0 || v.y < -.3 || Math.abs(v.x) > -v.y * 2 / 3) continue;
      assert(v.z + v.y / 2 > .003, `Manual adjustment bypassed nasal collision: ${JSON.stringify(fit)}`);
      count++;
    }
    assert(count > 20, 'Calibrated contact oracle must cover the bridge'); calibratedCases++;
  }
}
calibratedRig.dispose();
console.log(`PASS: ${calibratedCases} manual-adjustment/pose contact cases; alpha-surface clone and trim exclusions.`);
