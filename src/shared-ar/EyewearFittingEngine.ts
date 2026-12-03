import * as THREE from 'three';
import { EyewearRig, eyewearPose } from '../utils/landmarkEyewear';

export interface EyewearCalibration {
  horizontalOffsetMm?: number;
  scale?: number;
  ipdOffsetMm?: number;
  verticalOffsetMm?: number;
  depthOffsetMm?: number;
}

/** One coordinate convention for the website and the extension WebGL scene.
 * Mirroring belongs to the final camera/overlay presentation, never the pose.
 * The caller owns the single StableEyewearPose instance.
 */
export function placeEyewear(
  root: THREE.Group,
  rig: EyewearRig,
  pose: NonNullable<ReturnType<typeof eyewearPose>>,
  now: number,
  fit: EyewearCalibration = {},
) {
  const scale = rig.fittedFaceScale(pose, now)
    * (fit.scale ?? 1) * (63 + (fit.ipdOffsetMm ?? 0)) / 63;
  const offset = new THREE.Vector3()
    .addScaledVector(pose.xAxis, (fit.horizontalOffsetMm ?? 0) * pose.eyeSpan / 63)
    .addScaledVector(pose.yAxis, (fit.verticalOffsetMm ?? 0) * pose.eyeSpan / 63)
    .addScaledVector(pose.zAxis, (fit.depthOffsetMm ?? 0) * pose.eyeSpan / 63);
  root.position.copy(rig.fittedPosition(pose, scale, now, offset));
  root.quaternion.copy(pose.quaternion);
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);
  const leftEar = root.worldToLocal(pose.leftTemple.clone());
  const rightEar = root.worldToLocal(pose.rightTemple.clone());
  rig.fitTemples(leftEar, rightEar, now, {
    surface: pose.surface,
    origin: root.worldToLocal(pose.bridge.clone()),
    scale: pose.eyeSpan / scale,
  });
  return { faceWidth: leftEar.distanceTo(rightEar) };
}

export { EyewearRig };
