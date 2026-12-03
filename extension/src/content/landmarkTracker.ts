import type { FaceTrackerResult } from './picoDetector';

export interface EyewearCalibration {
  horizontalOffsetMm?: number;
  scale?: number;
  ipdOffsetMm?: number;
  verticalOffsetMm?: number;
  depthOffsetMm?: number;
}

export interface Validation3DData {
  visible: boolean;
  quaternion?: number[];
  position?: number[];
  scale?: number;
  triangles?: number;
  geometries?: number;
}

/** Run WASM in an extension-owned document, independent of the shop's script CSP. */
export class LandmarkTracker {
  private iframe: HTMLIFrameElement | null = null;
  private port: MessagePort | null = null;
  private ready = false;
  private trackerError: string | null = null;
  private busy = false;
  private lastVideoTime = -1;
  private lastReceived = 0;
  private result: FaceTrackerResult | null = null;
  private validationData: Validation3DData | null = null;
  private pendingSnapshotResolvers: Array<(dataUrl: string) => void> = [];
  private modelRequest = 0;
  private pendingModels = new Map<number, (result: { success: boolean; error?: string; processing?: string }) => void>();
  private calibration: EyewearCalibration = {};
  private overlay: ImageBitmap | null = null;
  private overlayAt = 0;
  private remoteCamera = false;
  private cameraWidth = 640;
  private cameraHeight = 480;
  private renderSize: { width: number; height: number; pixelRatio: number } | null = null;
  private cameraPromise: Promise<{ width: number; height: number }> | null = null;
  private cameraWaiter: {
    resolve: (info: { width: number; height: number }) => void;
    reject: (error: Error) => void;
    timer: number;
  } | null = null;

  /** Called when an extension-owned camera stream ends unexpectedly. */
  onCameraEnded: (() => void) | null = null;
  /** Called when a tracking result arrives from the extension-owned tracker. */
  onResult: ((result: FaceTrackerResult | null) => void) | null = null;

  start(container?: HTMLElement | null) {
    if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;
    if (this.iframe) {
      if (container && this.iframe.parentElement !== container) {
        container.appendChild(this.iframe);
        this.iframe.hidden = false;
      }
      return;
    }
    const iframe = document.createElement('iframe');
    iframe.id = 'lumen-mirror-3d-iframe';
    iframe.className = 'lumen-mirror-3d-iframe';
    iframe.setAttribute('allowtransparency', 'true');
    // The extension-owned document can request the camera without the shop's
    // own camera permission (sites may deny or block it entirely).
    iframe.setAttribute('allow', 'camera; microphone');
    iframe.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;border:0;pointer-events:none;z-index:4;background:transparent !important;background-color:transparent !important;';
    // Composite WebGL pixels into the camera surface, avoiding opaque iframe backgrounds.
    iframe.style.setProperty('opacity', '0', 'important');
    iframe.src = chrome.runtime.getURL('dist/tracker/index.html');
    iframe.onload = () => {
      const channel = new MessageChannel();
      this.port = channel.port1;
      this.port.onmessage = ({ data }) => {
        if (!data) return;
        if (data.type === 'ready') {
          this.ready = true;
          this.trackerError = null;
          // Camera metadata often arrives before WASM initialization finishes.
          // Replay its dimensions before sending any frames to the renderer.
          if (this.renderSize) this.port?.postMessage({ type: 'resize', ...this.renderSize });
          this.setCalibration(this.calibration);
        }
        if (data.type === 'model_loaded') {
          this.pendingModels.get(data.requestId)?.({ success: !!data.success, error: data.error, processing: data.processing });
          this.pendingModels.delete(data.requestId);
        }
        if (data.type === 'result') {
          this.trackerError = null;
          this.overlay?.close(); this.overlay = data.overlay ?? null;
          this.overlayAt = performance.now();
          this.busy = false;
          this.lastReceived = performance.now();
          this.result = data.result;
          this.onResult?.(data.result ?? null);
          if (data.validation3d) {
            this.validationData = data.validation3d;
          }
        }
        if (data.type === 'snapshot_result') {
          const resolvers = this.pendingSnapshotResolvers.splice(0, this.pendingSnapshotResolvers.length);
          for (const resolve of resolvers) resolve(data.dataUrl);
        }
        if (data.type === 'error') {
          this.busy = false;
          this.trackerError = String(data.error || 'The face tracker encountered an error.');
          console.warn('[Lumen landmarks]', data.error);
        }
        if (data.type === 'camera_started') {
          this.remoteCamera = true;
          this.cameraWidth = data.width || 640;
          this.cameraHeight = data.height || 480;
          const waiter = this.cameraWaiter;
          this.cameraWaiter = null;
          if (waiter) {
            clearTimeout(waiter.timer);
            waiter.resolve({ width: this.cameraWidth, height: this.cameraHeight });
          }
        }
        if (data.type === 'camera_error') {
          this.remoteCamera = false;
          const waiter = this.cameraWaiter;
          this.cameraWaiter = null;
          if (waiter) {
            clearTimeout(waiter.timer);
            const error = new Error(data.message || 'The extension camera could not start.');
            error.name = data.name || 'NotReadableError';
            waiter.reject(error);
          }
        }
        if (data.type === 'camera_ended') {
          if (!this.remoteCamera) return;
          this.remoteCamera = false;
          this.onCameraEnded?.();
        }
      };
      iframe.contentWindow?.postMessage({ type: 'lumen-tracker-connect' }, new URL(iframe.src).origin, [channel.port2]);
    };
    iframe.onerror = () => { this.trackerError = 'The extension face tracker could not be loaded. Reload the extension and page.'; };
    this.iframe = iframe;
    if (container) {
      container.appendChild(iframe);
    } else {
      iframe.hidden = true;
      document.body.appendChild(iframe);
    }
  }

  setCalibration(fit: EyewearCalibration) {
    this.calibration = { ...this.calibration, ...fit };
    if (this.port && this.ready) {
      this.port.postMessage({ type: 'calibration', fit });
    }
  }

  clearModel() {
    this.overlay?.close(); this.overlay = null;
    this.modelRequest++;
    this.cancelPendingModels();
    this.port?.postMessage({ type: 'clear_model' });
  }

  private cancelPendingModels() {
    for(const resolve of this.pendingModels.values())resolve({success:false,error:'Frame selection changed.'});
    this.pendingModels.clear();
  }

  async setImageModel(canvas: HTMLCanvasElement, geometry: any, id?: string): Promise<{ success: boolean; error?: string; processing?: string }> {
    const requestId = ++this.modelRequest;
    this.cancelPendingModels();
    this.port?.postMessage({type:'clear_model'});
    const deadline = performance.now() + 20000;
    while (!this.ready && this.iframe && requestId === this.modelRequest && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    if (!this.port || !this.ready || requestId !== this.modelRequest) {
      return { success: false, error: 'The 3D tracker is not ready yet.' };
    }
    try {
      const port = this.port;
      const bitmap = await createImageBitmap(canvas);
      if (port !== this.port || requestId !== this.modelRequest) {
        bitmap.close(); return { success: false, error: 'The frame selection changed while loading.' };
      }
      const completed = new Promise<{ success: boolean; error?: string; processing?: string }>(resolve => {
        const timer = setTimeout(() => {
          this.pendingModels.delete(requestId);
          resolve({ success: false, error: 'The 3D tracker took too long to prepare the frame.' });
          }, 65000);
        this.pendingModels.set(requestId, result => { clearTimeout(timer); resolve(result); });
      });
      port.postMessage({
        type: 'set_image_model',
        requestId,
        imageBitmap: bitmap,
        geometry,
        id,
      }, [bitmap]);
      return await completed;
    } catch (err) {
      console.warn('[Lumen tracker] Failed to send image model:', err);
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  setGlbModel(spec?: any): boolean {
    if (!this.port || !this.ready) return false;
    this.port.postMessage({ type: 'set_model', spec });
    return true;
  }

  resize(width: number, height: number, pixelRatio = window.devicePixelRatio) {
    if (![width, height, pixelRatio].every(Number.isFinite) || width <= 0 || height <= 0 || pixelRatio <= 0) return;
    this.renderSize = { width, height, pixelRatio };
    if (this.port && this.ready) {
      this.port.postMessage({ type: 'resize', ...this.renderSize });
    }
  }

  requestSnapshot(): Promise<string> {
    if (!this.port || !this.ready) {
      return Promise.reject(new Error('Tracker not ready for snapshot'));
    }
    return new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const idx = this.pendingSnapshotResolvers.indexOf(resolve);
        if (idx !== -1) this.pendingSnapshotResolvers.splice(idx, 1);
        reject(new Error('Snapshot timed out'));
      }, 5000);
      this.pendingSnapshotResolvers.push((url) => {
        clearTimeout(timeout);
        resolve(url);
      });
      this.port!.postMessage({ type: 'snapshot' });
    });
  }

  track(video: HTMLVideoElement): FaceTrackerResult | null {
    const now = performance.now();
    if (this.ready && !this.busy && video.readyState >= 2 && video.currentTime !== this.lastVideoTime) {
      this.busy = true;
      this.lastVideoTime = video.currentTime;
      const port = this.port;
      createImageBitmap(video, { resizeWidth: 480 }).then(bitmap => {
        if (this.port !== port) { bitmap.close(); return; }
        port?.postMessage({ type: 'frame', bitmap }, [bitmap]);
      }).catch(() => { this.busy = false; });
    }
    return now - this.lastReceived < 350 ? this.result : null;
  }

  get available() { return this.ready && !this.trackerError; }
  get error() { return this.trackerError; }
  get overlayBitmap() { return performance.now() - this.overlayAt < 350 ? this.overlay : null; }
  get validation3d() { return this.validationData; }
  get cameraActive() { return this.remoteCamera; }

  /**
   * Requests the camera from the extension-owned tracker document.
   * Survives site-level camera blocks and denied page permissions.
   */
  async startCamera(timeoutMs = 45000): Promise<{ width: number; height: number }> {
    if (this.remoteCamera) return { width: this.cameraWidth, height: this.cameraHeight };
    if (!this.iframe) throw new Error('The extension camera is not available on this page.');
    if (this.cameraPromise) return this.cameraPromise;
    const readyDeadline = performance.now() + 20000;
    while (!this.ready && this.iframe && performance.now() < readyDeadline) {
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    if (!this.port || !this.ready) throw new Error('The 3D tracker is not ready yet.');
    const promise = new Promise<{ width: number; height: number }>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (!this.cameraWaiter) return;
        this.cameraWaiter = null;
        reject(new Error('Timed out waiting for camera permission.'));
      }, timeoutMs);
      this.cameraWaiter = { resolve, reject, timer };
      this.port!.postMessage({ type: 'camera_start' });
    });
    this.cameraPromise = promise;
    const clear = () => { if (this.cameraPromise === promise) this.cameraPromise = null; };
    void promise.then(clear, clear);
    return promise;
  }

  stopCamera() {
    this.remoteCamera = false;
    const waiter = this.cameraWaiter;
    this.cameraWaiter = null;
    this.cameraPromise = null;
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Camera startup was cancelled.'));
    }
    this.port?.postMessage({ type: 'camera_stop' });
  }

  /** Shows or hides the extension camera layer inside the tracker iframe. */
  setVisible(visible: boolean) {
    this.iframe?.style.setProperty('opacity', visible ? '1' : '0', 'important');
  }

  close() {
    this.overlay?.close(); this.overlay = null;
    this.modelRequest++;
    for (const resolve of this.pendingModels.values()) resolve({ success: false, error: 'The mirror was closed while loading.' });
    this.pendingModels.clear();
    if (this.cameraWaiter) {
      clearTimeout(this.cameraWaiter.timer);
      this.cameraWaiter.reject(new Error('The mirror was closed while starting the camera.'));
      this.cameraWaiter = null;
    }
    this.cameraPromise = null;
    this.remoteCamera = false;
    this.renderSize = null;
    this.port?.postMessage({ type: 'camera_stop' });
    this.port?.close();
    this.iframe?.remove();
    this.port = null;
    this.iframe = null;
    this.ready = false;
    this.trackerError = null;
    this.busy = false;
    this.lastVideoTime = -1;
    this.result = null;
    this.validationData = null;
    this.pendingSnapshotResolvers = [];
  }
}
