import * as THREE from 'three';
import {
  eyewearPose,
  StableEyewearPose,
  faceSkullPose,
  faceOcclusionPoint,
  landmarkWorld,
  type Landmark,
} from '../utils/landmarkEyewear';

export type { Landmark };
export {
  eyewearPose,
  StableEyewearPose,
  faceSkullPose,
  faceOcclusionPoint,
  landmarkWorld,
};

export type EyewearPose = NonNullable<ReturnType<typeof eyewearPose>>;
