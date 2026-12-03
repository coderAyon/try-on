import * as THREE from 'three';
import { SharedEyewearScene } from '../../../src/shared-ar/EyewearRenderer';
import { loadImportedEyewear } from '../../../src/utils/importedEyewear';
import { buildParametricEyewear3D, type EyewearGeometryInput } from '../../../src/shared-ar/ParametricEyewearBuilder';
import type { Landmark } from '../../../src/shared-ar/FacePoseEngine';
import type { EyewearCalibration } from '../../../src/shared-ar/EyewearFittingEngine';

export class TrackerScene {
  readonly scene: SharedEyewearScene;
  readonly canvas: HTMLCanvasElement;
  private animFrame = 0;
  private resizeHandler: () => void;
  private pageHideHandler: () => void;
  private renderSize: { width: number; height: number; pixelRatio: number } | null = null;

  get root() { return this.scene.root; }
  get renderer() { return this.scene.renderer; }
  get camera() { return this.scene.camera; }

  private constructor(canvas: HTMLCanvasElement, triangles: number[]) {
    this.canvas = canvas;
    this.scene = new SharedEyewearScene(canvas, triangles);
    this.scene.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);

    this.resizeHandler = () => {
      // The iframe is a CSS crop of a camera-sized render surface. Resizing its
      // viewport must not replace the camera aspect ratio: the parent composites
      // these pixels over the original video, not over the iframe viewport.
      const size = this.renderSize;
      this.scene.resize(size?.width ?? window.innerWidth, size?.height ?? window.innerHeight,
        size?.pixelRatio ?? window.devicePixelRatio);
    };
    window.addEventListener('resize', this.resizeHandler);

    this.pageHideHandler = () => {
      this.dispose();
    };
    window.addEventListener('pagehide', this.pageHideHandler, { once: true });

    const loop = () => {
      this.scene.render();
      this.animFrame = requestAnimationFrame(loop);
    };
    this.animFrame = requestAnimationFrame(loop);
  }

  static async create(): Promise<TrackerScene> {
    document.documentElement.style.cssText = 'margin:0;padding:0;background:transparent !important;background-color:transparent !important;overflow:hidden;width:100%;height:100%';
    document.body.style.cssText = 'margin:0;padding:0;background:transparent !important;background-color:transparent !important;overflow:hidden;width:100%;height:100%';
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100vw;height:100vh;object-fit:cover;display:block;transform:scaleX(-1);background:transparent !important;background-color:transparent !important;';
    document.body.appendChild(canvas);

    const response = await fetch('../tracking/face-triangles.json');
    if (!response.ok) throw new Error('Face occlusion surface missing');
    const triangles = await response.json();

    const instance = new TrackerScene(canvas, triangles);
    try {
      if (new URLSearchParams(location.search).has('validate3d')) await instance.loadDefaultGlb();
      return instance;
    } catch (error) {
      instance.dispose();
      canvas.remove();
      throw error;
    }
  }

  async loadDefaultGlb() {
    const model = await loadImportedEyewear({
      path: '../tracking/validation-frame.glb',
      lensMeshes: ['obj9_mat2_0', 'obj10_mat2_0', 'obj11_mat3_0', 'obj12_mat4_0'],
    });
    this.scene.setModel(model, 'default-validation-frame');
    return model;
  }

  async loadGlb(spec: Parameters<typeof loadImportedEyewear>[0]) {
    const model = await loadImportedEyewear(spec);
    this.scene.setModel(model, spec.path);
    return model;
  }

  loadFromImageCutout(source: HTMLCanvasElement | ImageBitmap, geometry: EyewearGeometryInput, id = 'custom-frame') {
    let canvas: HTMLCanvasElement;
    if (source instanceof HTMLCanvasElement) {
      canvas = source;
    } else {
      canvas = document.createElement('canvas');
      canvas.width = source.width;
      canvas.height = source.height;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(source, 0, 0);
    }
    const model = buildParametricEyewear3D({ canvas, geometry, id });
    this.scene.setModel(model, id);
    return model;
  }

  setModel(model: THREE.Group, id = '') {
    this.scene.setModel(model, id);
  }

  resize(width: number, height: number, pixelRatio = window.devicePixelRatio) {
    if (![width, height, pixelRatio].every(Number.isFinite) || width <= 0 || height <= 0 || pixelRatio <= 0) return;
    this.renderSize = { width, height, pixelRatio };
    this.scene.resize(width, height, pixelRatio);
  }

  update(
    landmarks: Landmark[] | undefined,
    width: number,
    height: number,
    now: number,
    calibration?: EyewearCalibration,
  ) {
    // Also establish the aspect from actual capture frames when no metadata
    // message has arrived, or when the camera changes orientation/resolution.
    // A downsampled tracking frame can retain the larger render resolution.
    const size = this.renderSize;
    if (!size || Math.abs(width / height - size.width / size.height) > 0.001) {
      this.resize(width, height, size?.pixelRatio ?? window.devicePixelRatio);
    }
    return this.scene.update(landmarks, width, height, now, calibration);
  }

  render(now = performance.now()) {
    this.scene.render(now);
  }

  getSnapshotDataUrl(): string {
    return this.scene.getSnapshotDataUrl();
  }

  dispose() {
    cancelAnimationFrame(this.animFrame);
    window.removeEventListener('resize', this.resizeHandler);
    window.removeEventListener('pagehide', this.pageHideHandler);
    this.scene.dispose();
  }
}
