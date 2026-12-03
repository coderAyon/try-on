import * as THREE from 'three';
import { generateStudioEnvironment } from '../utils/environmentGenerator';
import { applyCameraMaterials } from './cameraMaterials';
import {
  EyewearRig,
  eyewearPose,
  StableEyewearPose,
  faceSkullPose,
  faceOcclusionPoint,
  type Landmark,
} from '../utils/landmarkEyewear';
import { placeEyewear, type EyewearCalibration } from './EyewearFittingEngine';

/** Camera-independent scene. Tracking is supplied by the session's detector. */
export class SharedEyewearScene {
  readonly scene = new THREE.Scene();
  readonly root = new THREE.Group();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 4000);
  readonly renderer: THREE.WebGLRenderer;
  private rig: EyewearRig | null = null;
  private stable = new StableEyewearPose();
  private faceGeometry = new THREE.BufferGeometry();
  private depth = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, side: THREE.DoubleSide });
  private face: THREE.Mesh;
  private skull = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), this.depth);
  private point = new THREE.Vector3();
  private view = new THREE.Vector3();
  private transform = new THREE.Matrix4();
  private scale = new THREE.Vector3();
  private inverse = new THREE.Quaternion();
  private lastGood = -Infinity;
  private width = 1;
  private height = 1;
  private environment: THREE.WebGLRenderTarget;

  constructor(canvas: HTMLCanvasElement, triangles: number[]) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.environment = generateStudioEnvironment(this.renderer, 'studio');
    this.scene.environment = this.environment.texture;
    this.camera.position.z = 1000;
    this.faceGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(468 * 3), 3));
    this.faceGeometry.setIndex(triangles);
    this.face = new THREE.Mesh(this.faceGeometry, this.depth);
    this.face.frustumCulled = false;
    this.face.renderOrder = this.skull.renderOrder = -10;
    this.scene.add(this.root, this.face, this.skull, new THREE.HemisphereLight(0xffffff, 0x716a60, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(-100, 200, 600);
    this.scene.add(key);
    this.hide();
  }

  resize(width: number, height: number, pixelRatio = 1) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setPixelRatio(Math.min(1.5, pixelRatio));
    this.renderer.setSize(this.width, this.height, false);
    Object.assign(this.camera, {
      left: -this.width / 2,
      right: this.width / 2,
      top: this.height / 2,
      bottom: -this.height / 2,
    });
    this.camera.updateProjectionMatrix();
  }

  setModel(model: THREE.Group, productId = '') {
    applyCameraMaterials(model);
    const next = new EyewearRig(model, productId);
    if (this.rig) {
      this.root.remove(this.rig.group);
      this.rig.dispose();
    }
    this.rig = next;
    this.root.add(next.group);
    this.stable.reset();
    this.lastGood = -Infinity;
    this.hide();
  }

  getCurrentRig() {
    return this.rig;
  }

  clearModel() {
    if (this.rig) { this.root.remove(this.rig.group); this.rig.dispose(); this.rig = null; }
    this.stable.reset(); this.lastGood = -Infinity; this.hide();
  }

  update(
    landmarks: Landmark[] | undefined,
    sourceWidth: number,
    sourceHeight: number,
    now: number,
    fit?: EyewearCalibration,
  ) {
    const cover = Math.max(this.width / sourceWidth, this.height / sourceHeight);
    const raw = landmarks && eyewearPose(landmarks, sourceWidth * cover, sourceHeight * cover);
    const pose = raw && this.stable.update(raw, now);
    if (!pose || !this.rig) {
      if (now - this.lastGood >= 140) {
        this.hide();
        this.stable.reset();
        this.rig?.resetFitRatio();
      }
      return null;
    }
    placeEyewear(this.root, this.rig, pose, now, fit);
    const skull = faceSkullPose(pose);
    this.skull.position.copy(skull.position);
    this.skull.quaternion.copy(skull.quaternion);
    this.skull.scale.copy(skull.scale);
    this.transform.compose(pose.bridge, pose.quaternion, this.scale.setScalar(pose.eyeSpan));
    this.view.set(0, 0, 1).applyQuaternion(this.inverse.copy(pose.quaternion).invert());
    const positions = this.faceGeometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < 468; i++) {
      faceOcclusionPoint(pose.surface[i], this.point, pose.skinProfile, this.view).applyMatrix4(this.transform);
      positions.setXYZ(i, this.point.x, this.point.y, this.point.z);
    }
    positions.needsUpdate = true;
    this.root.visible = this.face.visible = this.skull.visible = true;
    this.lastGood = now;
    return pose;
  }

  render(now = performance.now()) {
    if (now - this.lastGood >= 350) this.hide();
    this.renderer.render(this.scene, this.camera);
  }

  getSnapshotDataUrl(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  hide() {
    this.root.visible = this.face.visible = this.skull.visible = false;
  }

  dispose() {
    this.environment.dispose();
    this.rig?.dispose();
    this.rig = null;
    this.faceGeometry.dispose();
    this.skull.geometry.dispose();
    this.depth.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
