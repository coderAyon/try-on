/**
 * In-Page Floating AR Mirror Widget for Lumen Anywhere
 * Local MediaPipe iris tracking aligns the product's lens centres to the eyes.
 * Native/Pico detection supplies an approximate fit while WASM initializes.
 * Product contours generate separate optical meshes and fitted 3D temples.
 * Reconstruction remains approximate when source geometry is ambiguous.
 */

import { picoDetector } from './picoDetector';
import { LandmarkTracker } from './landmarkTracker';
import { prepareEyewear } from '../utils/prepareEyewear';
import { productCutout } from '../utils/productCutout';
import manifest from '../../manifest.json';

export interface MirrorFramePayload {
  frame: string;
  imageCandidates?: string[];
  title?: string;
  brand?: string;
  price?: number;
  domain?: string;
}

export interface EyewearGeometry {
  bridge: { x: number; y: number };
  opticalPupilY: number;
  frontWidth: number;
  lensSpan: number;
  roll: number;
  quality?: 'detected' | 'approximate';
}

class InPageMirror {
  private landmarks = new LandmarkTracker();
  private frameRequest = 0;
  private lastFaceSeen = 0;
  private container: HTMLElement | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private stream: MediaStream | null = null;
  private cameraStarting: Promise<void> | null = null;
  private cameraGeneration = 0;
  private cameraStatus: string | null = null;
  private cameraFailed = false;
  private remoteCamera = false;
  private frameStatus: string | null = null;
  private frameGeom: EyewearGeometry | null = null;

  // Buffer for fast real-time eye-level and head tracking
  private cvCanvas: HTMLCanvasElement | null = null;
  private cvCtx: CanvasRenderingContext2D | null = null;

  private cutoutCanvas: HTMLCanvasElement | null = null;
  private fallbackImage: HTMLImageElement | null = null;

  private isRunning: boolean = false;
  private isMinimized: boolean = false;
  private animFrameId: number = 0;

  // Fit calibration parameters (calibrated to human webcam eye-level)
  private userScale: number = 1.0;
  private userOffsetY: number = 0;
  private userOffsetX: number = 0;

  // Smoothed tracking state (EMA filter for silky smooth, jitter-free AR)
  private smoothX: number = 0;
  private smoothY: number = 0;
  private smoothWidth: number = 0;
  private smoothHeight: number = 0;
  private smoothRoll: number = 0;
  private hasInitializedPose: boolean = false;
  private hasFittedOnce: boolean = false;

  // Direct canvas drag-to-fit support
  private isDraggingGlasses: boolean = false;
  private lastMouseX: number = 0;
  private lastMouseY: number = 0;

  // Header window drag support
  private isDraggingWindow: boolean = false;
  private dragStartX: number = 0;
  private dragStartY: number = 0;

  private currentPayload: MirrorFramePayload | null = null;
  private photoLoopTimer: number = 0;

  /**
   * Opens or updates the in-page floating mirror with the specified sunglasses frame
   */
  public async open(payload: MirrorFramePayload) {
    this.resetCalibration();
    this.currentPayload = payload;

    if (!this.container) {
      this.createWidget();
    }

    this.updateProductInfo();
    this.show();
    // A tracker/extension reload failure must never block camera startup.
    const viewport = this.container?.querySelector<HTMLElement>('#lumen-viewport-area');
    this.landmarks.onResult = (tracker) => {
      if (!this.remoteCamera || !this.container) return;
      const badge = this.container.querySelector<HTMLElement>('#lumen-face-badge');
      if (!badge) return;
      if (tracker && tracker.detected) {
        this.lastFaceSeen = performance.now();
        const fitLabel = !tracker.eyeSpan || this.frameGeom?.quality === 'approximate'
          ? 'Approximate fit' : 'Eyes tracked';
        if (badge.textContent !== fitLabel) {
          badge.textContent = fitLabel;
          badge.style.background = 'rgba(16, 185, 129, 0.25)';
          badge.style.color = '#34d399';
        }
      } else if (badge.textContent !== 'Searching Face…') {
        badge.textContent = 'Searching Face…';
        badge.style.background = 'rgba(245, 158, 11, 0.20)';
        badge.style.color = '#f59e0b';
      }
    };
    try { this.landmarks.start(viewport); }
    catch (error) { console.warn('[Lumen Mirror] Tracker unavailable; refresh this shopping tab.', error); }

    if (this.isMinimized) {
      this.expand();
    }

    // 1. Immediately start webcam video
    if (!this.stream) {
      this.startCamera().catch((err) => {
        console.error('[Lumen Mirror] Camera error:', err);
      });
    }

    // 2. Load & isolate sunglasses image with reflection-stripping
    this.setStatus('Fitting frame…');
    const request = this.frameRequest + 1;
    this.loadAndProcessFrame(payload.frame, payload.imageCandidates).catch((err) => {
      if (request !== this.frameRequest || !this.container) return;
      console.warn('[Lumen Mirror] Frame processing failed:', err);
      this.setStatus(err instanceof Error ? err.message : 'Could not prepare this product image.');
    });
  }

  /**
   * Creates the floating mirror DOM structure
   */
  private createWidget() {
    const existing = document.getElementById('lumen-floating-mirror');
    if (existing) {
      existing.dispatchEvent(new Event('lumen-mirror-dispose'));
      // Also release streams owned by an older extension version without this event.
      existing.querySelectorAll('video').forEach(video => {
        (video.srcObject as MediaStream | null)?.getTracks?.().forEach(track => track.stop());
        video.srcObject = null;
      });
      existing.remove();
    }

    const widget = document.createElement('div');
    widget.id = 'lumen-floating-mirror';
    widget.className = 'lumen-mirror-box';
    widget.innerHTML = `
      <!-- Header / Drag Bar -->
      <div class="lumen-mirror-header" id="lumen-mirror-drag-handle">
        <div class="lumen-mirror-brand">
          <span class="lumen-mirror-logo">🕶️</span>
          <span class="lumen-mirror-title" title="Composited 3D renderer — build ${manifest.version}">Lumen AR Mirror · ${manifest.version}</span>
          <span class="lumen-live-dot" id="lumen-face-status" title="Camera Active"></span>
          <span class="lumen-face-lock-badge" id="lumen-face-badge">Live AR Fit</span>
        </div>
        <div class="lumen-mirror-actions">
          <button class="lumen-btn-icon" id="lumen-btn-minimize" title="Minimize to pill">_</button>
          <button class="lumen-btn-icon lumen-btn-close" id="lumen-btn-close" title="Close mirror">✕</button>
        </div>
      </div>

      <!-- Active Frame Banner -->
      <div class="lumen-mirror-meta">
        <span class="lumen-meta-title" id="lumen-meta-title">Sunglasses</span>
        <span class="lumen-meta-brand" id="lumen-meta-brand">Store Frame</span>
      </div>

      <!-- Camera Viewport Container -->
      <div class="lumen-mirror-viewport" id="lumen-viewport-area">
        <video id="lumen-mirror-video" playsinline autoplay muted></video>
        <canvas id="lumen-mirror-canvas"></canvas>
        <div class="lumen-mirror-flash" id="lumen-mirror-flash"></div>
        <div class="lumen-mirror-status" id="lumen-mirror-status">
          <div class="lumen-status-spinner"></div>
          <span class="lumen-status-text">Starting Camera…</span>
        </div>
      </div>

      <!-- Interactive Controls Toolbar -->
      <div class="lumen-mirror-controls">
        <button class="lumen-ctrl-btn" id="lumen-btn-camera" title="Start or retry camera">Camera</button>
        <button class="lumen-ctrl-btn" id="lumen-btn-photo" title="Try on using a face photo">Photo</button>
        <input type="file" id="lumen-face-photo-input" accept="image/*" style="display:none" />
        <div class="lumen-ctrl-group">
          <span class="lumen-ctrl-label">Size:</span>
          <button class="lumen-ctrl-btn" id="lumen-btn-scale-down" title="Scale smaller">-</button>
          <span class="lumen-ctrl-val" id="lumen-val-scale">100%</span>
          <button class="lumen-ctrl-btn" id="lumen-btn-scale-up" title="Scale larger">+</button>
        </div>

        <div class="lumen-ctrl-group">
          <span class="lumen-ctrl-label">Nose:</span>
          <button class="lumen-ctrl-btn" id="lumen-btn-move-up" title="Move higher">▲</button>
          <button class="lumen-ctrl-btn" id="lumen-btn-move-down" title="Move lower">▼</button>
        </div>

        <div class="lumen-ctrl-group lumen-ctrl-right">
          <button class="lumen-snap-btn" id="lumen-btn-snapshot" title="Take a photo">📸 Snap</button>
          <button class="lumen-ctrl-btn" id="lumen-btn-reset" title="Reset adjustments">↺</button>
        </div>
      </div>

      <!-- Minimized Floating Pill (visible when minimized) -->
      <div class="lumen-minimized-pill" id="lumen-minimized-pill">
        <span class="lumen-pill-icon">🕶️</span>
        <span class="lumen-pill-text" id="lumen-pill-text">Lumen Mirror Active</span>
        <span class="lumen-pill-expand">✦ Click to view</span>
      </div>
    `;

    document.body.appendChild(widget);
    this.container = widget;
    widget.addEventListener('lumen-mirror-dispose', () => this.close(), { once: true });

    this.videoEl = widget.querySelector<HTMLVideoElement>('#lumen-mirror-video');
    this.canvasEl = widget.querySelector<HTMLCanvasElement>('#lumen-mirror-canvas');
    if (this.canvasEl) {
      this.ctx = this.canvasEl.getContext('2d', { alpha: true });
    }

    this.cvCanvas = document.createElement('canvas');
    this.cvCanvas.width = 240;
    this.cvCanvas.height = 180;
    this.cvCtx = this.cvCanvas.getContext('2d', { willReadFrequently: true });

    this.attachEvents();
  }

  /**
   * Attaches interactive event handlers (buttons, sliders, direct mouse drag)
   */
  private attachEvents() {
    if (!this.container || !this.canvasEl) return;
    this.container.querySelector('#lumen-btn-camera')?.addEventListener('click', () => {
      if (!this.isRunning) void this.startCamera();
    });

    const photoInput = this.container.querySelector<HTMLInputElement>('#lumen-face-photo-input');
    this.container.querySelector('#lumen-btn-photo')?.addEventListener('click', () => {
      photoInput?.click();
    });
    photoInput?.addEventListener('change', () => {
      const file = photoInput.files?.[0];
      photoInput.value = '';
      if (file) void this.useFacePhoto(file);
    });

    // Close button
    const closeBtn = this.container.querySelector('#lumen-btn-close');
    closeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });

    // Minimize button
    const minBtn = this.container.querySelector('#lumen-btn-minimize');
    minBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMinimize();
    });

    // Minimized pill click -> expand
    const pill = this.container.querySelector('#lumen-minimized-pill');
    pill?.addEventListener('click', () => {
      this.expand();
    });

    // Fit Controls
    const scaleUp = this.container.querySelector('#lumen-btn-scale-up');
    scaleUp?.addEventListener('click', () => this.adjustScale(0.08));

    const scaleDown = this.container.querySelector('#lumen-btn-scale-down');
    scaleDown?.addEventListener('click', () => this.adjustScale(-0.08));

    const moveUp = this.container.querySelector('#lumen-btn-move-up');
    moveUp?.addEventListener('click', () => this.adjustOffsetY(-12));

    const moveDown = this.container.querySelector('#lumen-btn-move-down');
    moveDown?.addEventListener('click', () => this.adjustOffsetY(12));

    const resetBtn = this.container.querySelector('#lumen-btn-reset');
    resetBtn?.addEventListener('click', () => this.resetCalibration());

    const snapBtn = this.container.querySelector('#lumen-btn-snapshot');
    snapBtn?.addEventListener('click', () => this.takeSnapshot());

    // Direct canvas drag-and-drop: click and drag the glasses directly to any position!
    this.canvasEl.style.cursor = 'grab';
    this.canvasEl.addEventListener('mousedown', (e) => {
      this.isDraggingGlasses = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.canvasEl!.style.cursor = 'grabbing';
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isDraggingGlasses || !this.canvasEl) return;
      const rect = this.canvasEl.getBoundingClientRect();
      const scaleX = this.canvasEl.width / (rect.width || 1);
      const scaleY = this.canvasEl.height / (rect.height || 1);
      const dx = (e.clientX - this.lastMouseX) * scaleX;
      const dy = (e.clientY - this.lastMouseY) * scaleY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;

      // Follow cursor directly
      this.userOffsetX += dx;
      this.userOffsetY += dy;
      this.syncCalibration();
    });

    window.addEventListener('mouseup', () => {
      if (this.isDraggingGlasses) {
        this.isDraggingGlasses = false;
        if (this.canvasEl) this.canvasEl.style.cursor = 'grab';
      }
    });

    // Drag header handle to move window around screen
    const header = this.container.querySelector('#lumen-mirror-drag-handle') as HTMLElement;
    if (header) {
      header.addEventListener('mousedown', (e) => {
        if ((e.target as HTMLElement).closest('.lumen-btn-icon, .lumen-btn-studio')) return;
        this.isDraggingWindow = true;
        const rect = this.container!.getBoundingClientRect();
        this.dragStartX = e.clientX - rect.left;
        this.dragStartY = e.clientY - rect.top;
        header.style.cursor = 'grabbing';
      });

      window.addEventListener('mousemove', (e) => {
        if (!this.isDraggingWindow || !this.container) return;
        const newLeft = e.clientX - this.dragStartX;
        const newTop = e.clientY - this.dragStartY;
        this.container.style.left = `${Math.max(10, Math.min(window.innerWidth - 360, newLeft))}px`;
        this.container.style.top = `${Math.max(10, Math.min(window.innerHeight - 440, newTop))}px`;
        this.container.style.bottom = 'auto';
        this.container.style.right = 'auto';
      });

      window.addEventListener('mouseup', () => {
        if (this.isDraggingWindow && header) {
          this.isDraggingWindow = false;
          header.style.cursor = 'grab';
        }
      });
    }
  }

  /**
   * Opens the full 3D AR Virtual Try-On Studio in a dedicated browser tab
   */
  public openFullStudio() {
    if (!this.currentPayload) return;
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({
          type: 'OPEN_TRYON',
          payload: {
            frame: this.currentPayload.frame,
            title: this.currentPayload.title,
            brand: this.currentPayload.brand,
            price: this.currentPayload.price,
            domain: window.location.hostname,
          },
        });
      }
    } catch (err) {
      console.warn('[Lumen Mirror] Failed to send OPEN_TRYON message:', err);
    }
  }

  /**
   * Updates title and metadata
   */
  private updateProductInfo() {
    if (!this.container || !this.currentPayload) return;
    const titleEl = this.container.querySelector('#lumen-meta-title');
    const brandEl = this.container.querySelector('#lumen-meta-brand');
    const pillText = this.container.querySelector('#lumen-pill-text');

    const brand = this.currentPayload.brand || 'Eyewear Store';
    const title = this.currentPayload.title || 'Sunglasses';

    if (titleEl) titleEl.textContent = title;
    if (brandEl) brandEl.textContent = brand;
    if (pillText) pillText.textContent = `${brand} · ${title}`;
  }

  /**
   * Status overlay helper
   */
  private setStatus(msg: string | null) {
    this.frameStatus = msg;
    this.renderStatus();
  }

  private setCameraStatus(msg: string | null) {
    this.cameraStatus = msg;
    const badge=this.container?.querySelector('#lumen-face-badge');
    if(badge)badge.textContent=msg?'Camera offline':'Finding face';
    const dot=this.container?.querySelector<HTMLElement>('#lumen-face-status');
    if(dot){dot.style.background=msg?'#94a3b8':'#10b981';dot.style.boxShadow=msg?'none':'';dot.title=msg?'Camera not active':'Camera active';}
    this.renderStatus();
  }

  private renderStatus() {
    if (!this.container) return;
    const msg = this.cameraStatus || this.frameStatus;
    const statusEl = this.container.querySelector<HTMLElement>('#lumen-mirror-status');
    const textEl = this.container.querySelector<HTMLElement>('.lumen-status-text');
    if (!statusEl || !textEl) return;
    const spinner=statusEl.querySelector<HTMLElement>('.lumen-status-spinner');
    if(spinner)spinner.style.display=this.cameraFailed?'none':'';
    statusEl.classList.toggle('lumen-status-toast', !this.cameraStatus && !!this.frameStatus);

    if (msg) {
      textEl.textContent = msg;
      statusEl.style.display = 'flex';
    } else {
      statusEl.style.display = 'none';
    }
  }

  /**
   * Starts user webcam video stream
   */
  private startCamera(): Promise<void> {
    if (this.cameraStarting) return this.cameraStarting;
    if (this.isRunning && (this.remoteCamera || this.stream?.getVideoTracks().some(track => track.readyState === 'live'))) return Promise.resolve();
    const generation = this.cameraGeneration;
    const pending = this.acquireCamera(generation);
    this.cameraStarting = pending;
    const clearPending = () => { if (this.cameraStarting === pending) this.cameraStarting = null; };
    void pending.then(clearPending, clearPending);
    return pending;
  }

  private async acquireCamera(generation: number) {
    this.stopPhotoLoop();
    this.cameraFailed = false;
    this.landmarks.onCameraEnded = () => this.handleCameraEnded();
    this.setCameraStatus('Allow camera access in the browser prompt…');
    let pageError: any = null;
    try {
      await this.acquirePageCamera(generation);
      return;
    } catch (error: any) {
      pageError = error;
      // A site may deny or outright block camera access. The extension-owned
      // tracker document is not bound by the shop's camera permission, so retry
      // there before showing a failure.
      if (generation !== this.cameraGeneration || !this.container) return;
      if (error?.name === 'NotFoundError') {
        this.failCamera(error, error);
        return;
      }
    }
    if (['NotReadableError', 'AbortError'].includes(pageError?.name)) {
      // Allow Windows Media Foundation to release any device handle from the failed page attempt
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (generation !== this.cameraGeneration || !this.container) return;
    try {
      await this.acquireExtensionCamera(generation);
    } catch (extensionError: any) {
      if (generation !== this.cameraGeneration) return;
      this.failCamera(pageError, extensionError);
    }
  }

  private stopPhotoLoop() {
    if (this.photoLoopTimer) {
      window.clearInterval(this.photoLoopTimer);
      this.photoLoopTimer = 0;
    }
  }

  private async useFacePhoto(file: File) {
    this.cameraGeneration++;
    this.cameraStarting = null;
    this.stopPhotoLoop();
    this.remoteCamera = false;
    this.landmarks.stopCamera();
    this.landmarks.setVisible(false);
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.hasFittedOnce = false;

    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (!this.container || !this.videoEl) return;

      const w = 640, h = 480;
      const surface = document.createElement('canvas');
      surface.width = w;
      surface.height = h;
      const sctx = surface.getContext('2d');
      if (!sctx) return;

      const drawMirroredSource = () => {
        sctx.fillStyle = '#0f172a';
        sctx.fillRect(0, 0, w, h);
        const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        // Mirror once here so the mirror loop displays the photo unflipped.
        sctx.save();
        sctx.translate(w, 0);
        sctx.scale(-1, 1);
        sctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        sctx.restore();
      };
      drawMirroredSource();
      const stream = surface.captureStream(12);
      this.photoLoopTimer = window.setInterval(drawMirroredSource, 120);
      this.stream = stream;
      this.videoEl.muted = true;
      this.videoEl.srcObject = stream;
      await this.videoEl.play();
      this.syncCanvasDimensions();
      this.cameraFailed = false;
      this.setCameraStatus(null);
      this.isRunning = true;
      this.startRenderLoop();
    } catch (err) {
      this.stopPhotoLoop();
      this.setCameraStatus('Could not load that face photo. Choose a clear portrait image.');
      console.warn('[Lumen Mirror] Face photo error:', err);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * Camera inside the page origin: lowest latency, but bound to the shop's
   * camera permission and Permissions-Policy.
   */
  private async acquirePageCamera(generation: number) {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new DOMException('Camera API is not available on this page.', 'SecurityError');
    }

    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    const preferred = {
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    };
    let acquired: MediaStream | null = null;
    try {
      acquired = await navigator.mediaDevices.getUserMedia(preferred);
    } catch (error: any) {
      if (!['NotReadableError', 'AbortError', 'OverconstrainedError'].includes(error?.name)) throw error;
      this.setCameraStatus('Reconnecting camera…');
      await new Promise(resolve => setTimeout(resolve, 450));
      if (generation !== this.cameraGeneration || !this.videoEl) return;
      try {
        acquired = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } catch (retryError: any) {
        if (!['NotReadableError','AbortError','OverconstrainedError'].includes(retryError?.name)) throw retryError;
        const cameras=(await navigator.mediaDevices.enumerateDevices()).filter(device=>device.kind==='videoinput');
        let lastError=retryError;
        for(const camera of cameras){
          if(generation!==this.cameraGeneration||!this.videoEl)return;
          try {
            acquired=await navigator.mediaDevices.getUserMedia({video:{deviceId:{exact:camera.deviceId}},audio:false});
            break;
          } catch(deviceError){lastError=deviceError;}
        }
        if(!acquired)throw lastError;
      }
    }
    const stream = acquired;

    if (generation !== this.cameraGeneration || !this.videoEl) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    if (this.remoteCamera) {
      this.remoteCamera = false;
      this.landmarks.stopCamera();
      this.landmarks.setVisible(false);
    }
    this.stream = stream;
    const video = this.videoEl;
    video.muted = true;
    video.srcObject = stream;
    try {
      await video.play();
    } catch (error) {
      // A permission grant can succeed even if playback setup fails. Release
      // that newly opened device before trying the extension-owned fallback;
      // otherwise the fallback may collide with our own still-live stream.
      stream.getTracks().forEach(track => track.stop());
      if (video.srcObject === stream) video.srcObject = null;
      if (this.stream === stream) this.stream = null;
      throw error;
    }
    if (generation !== this.cameraGeneration || video !== this.videoEl) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.syncCanvasDimensions();

    this.setCameraStatus(null);
    this.isRunning = true;
    this.startRenderLoop();
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (this.stream !== stream || generation !== this.cameraGeneration) return;
      this.isRunning = false;
      this.stream = null;
      this.setCameraStatus('Camera disconnected. Reconnect it and click Camera.');
    }, { once: true });
  }

  /**
   * Camera inside the extension's own document. The tracker iframe renders the
   * video and the 3D glasses, so the shopper's site never needs camera access.
   */
  private async acquireExtensionCamera(generation: number) {
    this.setCameraStatus('Connecting Lumen camera… Allow the camera prompt for Lumen.');
    // Chrome can suppress permission prompts from a fully transparent iframe.
    // The status layer stays above it while the extension page requests access.
    this.landmarks.setVisible(true);
    const info = await this.landmarks.startCamera();
    if (generation !== this.cameraGeneration || !this.container) {
      this.landmarks.stopCamera();
      return;
    }
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.remoteCamera = true;
    this.cameraFailed = false;
    this.isRunning = true;
    this.applyRemoteDimensions(info.width || 640, info.height || 480);
    this.landmarks.setVisible(true);
    this.setCameraStatus(null);
    const badge = this.container.querySelector<HTMLElement>('#lumen-face-badge');
    if (badge) {
      badge.textContent = 'Live AR Fit';
      badge.style.background = 'rgba(16, 185, 129, 0.25)';
      badge.style.color = '#34d399';
    }
  }

  private applyRemoteDimensions(width: number, height: number) {
    if (this.canvasEl) {
      this.canvasEl.width = width;
      this.canvasEl.height = height;
    }
    const vp = this.container?.querySelector<HTMLElement>('#lumen-viewport-area');
    if (vp) {
      vp.style.height = 'auto';
      vp.style.aspectRatio = `${width} / ${height}`;
    }
    this.landmarks.resize(width, height);
    if (!this.hasInitializedPose) {
      this.smoothX = width * 0.5;
      this.smoothY = height * 0.40;
      this.smoothWidth = width * 0.42;
      this.smoothHeight = height * 0.18;
      this.smoothRoll = 0;
      this.hasInitializedPose = true;
    }
  }

  private handleCameraEnded() {
    if (!this.remoteCamera) return;
    this.remoteCamera = false;
    this.isRunning = false;
    this.landmarks.setVisible(false);
    this.setCameraStatus('Camera disconnected. Click Camera to reconnect.');
  }

  private failCamera(pageError: any, extensionError: any) {
    const stream = this.stream;
    this.stream = null;
    stream?.getTracks().forEach(track => track.stop());
    if (this.videoEl?.srcObject === stream) this.videoEl.srcObject = null;
    this.isRunning = false;
    this.cameraFailed = true;
    this.remoteCamera = false;
    // Also cancel the extension-owned capture. It may still be opening after
    // a timeout or a late permission response; leaving it alive makes the next
    // retry collide with the device it already acquired.
    this.landmarks.stopCamera();
    this.landmarks.setVisible(false);
    console.error('[Lumen Mirror] Camera error:', pageError, extensionError);
    const messages: Record<string, string> = {
      NotAllowedError: 'Camera permission is blocked. Allow Camera for Lumen in the browser prompt, then click Camera.',
      SecurityError: 'This page blocks camera access. Open the product in a new tab, then click Camera.',
      NotFoundError: 'No camera found. Connect a webcam, then click Camera.',
      NotReadableError: 'The browser could not start this camera. Close other apps using it, then click Camera.',
      AbortError: 'Camera startup was interrupted. Click Camera to retry.',
    };
    const known = (error: any) => !!error && ['NotAllowedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'AbortError', 'NotSupportedError'].includes(error.name);
    const active = known(extensionError) ? extensionError : (known(pageError) ? pageError : extensionError || pageError);
    const details = [
      pageError && `page ${pageError.name || 'Error'}: ${pageError.message || pageError}`,
      extensionError && `Lumen ${extensionError.name || 'Error'}: ${extensionError.message || extensionError}`,
    ].filter(Boolean).join(' | ');
    this.setCameraStatus((messages[active?.name] || 'Camera could not start. Check the webcam connection and click Camera.') + (details ? ` (${details})` : ''));
  }

  /**
   * Syncs canvas dimensions to video
   */
  private syncCanvasDimensions() {
    if (!this.videoEl || !this.canvasEl) return;
    const w = this.videoEl.videoWidth || 640;
    const h = this.videoEl.videoHeight || 480;
    this.canvasEl.width = w;
    this.canvasEl.height = h;

    // Preserve the video aspect ratio in the display as well as the canvas.
    const vp = this.container?.querySelector<HTMLElement>('#lumen-viewport-area');
    if (vp) {
      vp.style.height = 'auto';
      vp.style.aspectRatio = `${w} / ${h}`;
    }
    this.landmarks.resize(w, h);

    // Centered webcam resting pose
    if (!this.hasInitializedPose) {
      this.smoothX = w * 0.5;
      this.smoothY = h * 0.40;
      this.smoothWidth = w * 0.42;
      this.smoothHeight = w * 0.18;
      this.smoothRoll = 0;
      this.hasInitializedPose = true;
    }
  }

  /**
   * Loads image via background data URL proxy or direct image with fallback
   */
  private async loadAndProcessFrame(srcUrl: string, alternatives: string[] = []) {
    const request = ++this.frameRequest;
    this.landmarks.clearModel();
    this.cutoutCanvas = null;
    this.fallbackImage = null;
    this.frameGeom = null;
    let lastError: unknown;
    let image: HTMLImageElement | null = null;
    if (srcUrl.endsWith('.glb') || srcUrl.includes('validation-frame')) {
      throw new Error('Select a product image. GLB validation is available only in the engineering test.');
    }
    const candidates = Array.from(new Set([srcUrl, ...alternatives.filter(url => typeof url === 'string')])).slice(0, 6);
    for (const candidate of candidates) {
      try {
        let resolved = candidate;
        if (/^data:image\//i.test(candidate)) {
          if (candidate.length > 22_000_000) throw new Error('This embedded image is too large. Choose a smaller product image.');
        } else if (!candidate.startsWith('blob:') && typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime?.sendMessage) {
          const response = await new Promise<any>((resolve) => {
            const timer = setTimeout(() => resolve(null), 12000);
            chrome.runtime.sendMessage({ type: 'FETCH_IMAGE_DATA_URL', payload: { url: candidate } }, (reply) => {
              clearTimeout(timer);
              resolve(chrome.runtime?.lastError ? null : reply);
            });
          });
          if (response) {
            if (!response.success || !response.dataUrl) throw new Error(response.error || 'The product image could not be fetched.');
            resolved = response.dataUrl;
          }
          // If response is null (e.g. extension context invalidated), fall back to direct image load
        }
        if (request !== this.frameRequest) return;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { img.src = ''; reject(new Error('Image loading timed out')); }, 12000);
          img.onload = () => { clearTimeout(timer); resolve(); };
          img.onerror = () => { clearTimeout(timer); reject(new Error('Image unavailable')); };
          img.src = resolved;
        });
        if (request !== this.frameRequest) return;
        if (!img.naturalWidth || !img.naturalHeight) throw new Error('The selected image has no readable pixels.');
        if (img.naturalWidth * img.naturalHeight > 24_000_000) throw new Error('This image is too large to process locally. Choose a smaller product image.');
        image = img;
        break;
      } catch (error) {
        if (request !== this.frameRequest) return;
        lastError = error;
      }
    }
    if (!image) throw lastError || new Error('No usable product image');
    const prepared = this.prepareFrame(image);
    this.frameGeom = prepared.geometry;
    this.cutoutCanvas = prepared.canvas;
    this.setStatus('Preparing frame on this device… This can take up to a minute.');
    // Retry URLs only for acquisition failures. A reconstruction failure must
    // not trigger expensive inference again on every thumbnail of the product.
    const loaded = await this.landmarks.setImageModel(prepared.canvas, prepared.geometry, this.currentPayload?.title);
    if (request !== this.frameRequest) return;
    if (!loaded.success) {
      throw new Error(`3D frame could not load: ${loaded.error || 'unknown tracker error'}. Reopen the mirror to retry.`);
    }
    const badge = this.container?.querySelector<HTMLElement>('#lumen-face-badge');
    if (badge) {
      const engine = loaded.processing || 'processing-status-unavailable';
      const perspective = prepared.geometry.perspective || 'not-rectified';
      badge.title = `Source: ${image.naturalWidth} × ${image.naturalHeight}; frame prep: ${engine}; source perspective: ${perspective}; fit quality: ${prepared.geometry.quality || 'approximate'}. AI segmentation refines visible lens boundaries; it cannot recover hidden 3D geometry from one photo.`;
    }
    this.setStatus(null);
  }

  private prepareFrame(image: HTMLImageElement | HTMLCanvasElement) {
    return prepareEyewear(image);
  }

  private removeBackground(image: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement {
    return productCutout(image);
  }

  private analyzeEyewearGeometry(canvas: HTMLCanvasElement): EyewearGeometry {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const width = canvas.width;
    const height = canvas.height;
    if (!ctx) {
      return {
        bridge: { x: width * 0.5, y: height * 0.44 },
        opticalPupilY: height * 0.42,
        frontWidth: width,
        lensSpan: width * 0.44,
        roll: 0,
      };
    }
    const { data } = ctx.getImageData(0, 0, width, height);

    const density = new Float32Array(width);
    const colTopY = new Int32Array(width).fill(-1);
    const colBotY = new Int32Array(width).fill(-1);
    const colCenterY = new Float32Array(width);
    let maxD = 0;

    for (let x = 0; x < width; x++) {
      let topY = -1, botY = -1, count = 0;
      for (let y = 0; y < height; y++) {
        if (data[(y * width + x) * 4 + 3] > 25) {
          if (topY < 0) topY = y;
          botY = y;
          count++;
        }
      }
      if (topY >= 0) {
        colTopY[x] = topY;
        colBotY[x] = botY;
        colCenterY[x] = (topY + botY) * 0.5;
        density[x] = count;
        if (count > maxD) maxD = count;
      }
    }

    if (maxD < 4) {
      return {
        bridge: { x: width * 0.5, y: height * 0.44 },
        opticalPupilY: height * 0.42,
        frontWidth: width,
        lensSpan: width * 0.44,
        roll: 0,
      };
    }

    let frontMinX = width, frontMaxX = 0;
    for (let x = 0; x < width; x++) {
      if (density[x] > 0) {
        frontMinX = Math.min(frontMinX, x);
        frontMaxX = Math.max(frontMaxX, x);
      }
    }

    const frontWidth = Math.max(20, frontMaxX - frontMinX + 1);
    const midX = (frontMinX + frontMaxX) * 0.5;

    const smoothed = new Float32Array(width);
    const win = Math.max(2, Math.round(width * 0.025));
    for (let x = 0; x < width; x++) {
      let sum = 0, count = 0;
      for (let k = Math.max(0, x - win); k <= Math.min(width - 1, x + win); k++) {
        sum += density[k];
        count++;
      }
      smoothed[x] = sum / count;
    }

    let peakLeftX = frontMinX, maxLeft = 0;
    for (let x = frontMinX; x < midX; x++) {
      if (smoothed[x] > maxLeft) { maxLeft = smoothed[x]; peakLeftX = x; }
    }

    let peakRightX = Math.round(midX), maxRight = 0;
    for (let x = Math.round(midX); x <= frontMaxX; x++) {
      if (smoothed[x] > maxRight) { maxRight = smoothed[x]; peakRightX = x; }
    }

    // Flat lens interiors have many equally tall columns. Their weighted centre
    // is the optical anchor; the first maximum is usually an outside rim.
    const lensCenter = (lo: number, hi: number, fallback: number) => {
      let mass = 0, sum = 0;
      for (let x = Math.ceil(lo); x <= Math.floor(hi); x++) {
        const w = smoothed[x] ** 2;
        mass += w; sum += x * w;
      }
      return mass ? Math.round(sum / mass) : fallback;
    };
    peakLeftX = lensCenter(frontMinX + frontWidth * 0.10, midX - frontWidth * 0.05, peakLeftX);
    peakRightX = lensCenter(midX + frontWidth * 0.05, frontMaxX - frontWidth * 0.10, peakRightX);

    let minValley = 999, bridgeX = Math.round((peakLeftX + peakRightX) * 0.5);
    for (let x = peakLeftX; x <= peakRightX; x++) {
      if (smoothed[x] < minValley) { minValley = smoothed[x]; bridgeX = x; }
    }
    bridgeX = (peakLeftX + peakRightX) / 2;

    const lensSpan = Math.max(20, peakRightX - peakLeftX);

    // Compute roll via mass centroid of left lens vs right lens (temple-arm immune)
    let leftMass = 0, leftYMass = 0;
    let rightMass = 0, rightYMass = 0;

    for (let y = 0; y < height; y++) {
      for (let x = frontMinX; x <= frontMaxX; x++) {
        const a = data[(y * width + x) * 4 + 3];
        if (a > 25) {
          if (x >= frontMinX + frontWidth * 0.15 && x <= bridgeX - frontWidth * 0.05) {
            leftMass += a;
            leftYMass += y * a;
          } else if (x >= bridgeX + frontWidth * 0.05 && x <= frontMaxX - frontWidth * 0.15) {
            rightMass += a;
            rightYMass += y * a;
          }
        }
      }
    }

    const leftCentroidY = leftMass > 0 ? leftYMass / leftMass : colCenterY[peakLeftX];
    const rightCentroidY = rightMass > 0 ? rightYMass / rightMass : colCenterY[peakRightX];

    let roll = Math.atan2(rightCentroidY - leftCentroidY, lensSpan);
    // Ignore micro-tilt (< 1.8 degrees) to keep glasses clean and level
    if (Math.abs(roll) < 0.032) roll = 0;

    let lensTopY = height, lensBottomY = 0;
    const sampleCols = [peakLeftX, peakRightX, Math.round((peakLeftX + bridgeX) * 0.5), Math.round((peakRightX + bridgeX) * 0.5)];
    for (const x of sampleCols) {
      if (x >= 0 && x < width && colTopY[x] >= 0) {
        lensTopY = Math.min(lensTopY, colTopY[x]);
        lensBottomY = Math.max(lensBottomY, colBotY[x]);
      }
    }
    const lensHeight = Math.max(16, lensBottomY - lensTopY + 1);
    const opticalPupilY = lensTopY + lensHeight * 0.38;
    const bridgeY = (leftCentroidY + rightCentroidY) * 0.5;

    return {
      bridge: { x: bridgeX, y: bridgeY },
      opticalPupilY,
      frontWidth,
      lensSpan,
      roll,
    };
  }

  /**
   * Native Face & Eye Tracker
   */
  private trackFaceFeatures() {
    if (!this.cvCtx || !this.cvCanvas || !this.videoEl) return null;
    const precise = this.landmarks.track(this.videoEl);
    if (this.landmarks.available) return precise;
    return picoDetector.track(this.videoEl, this.cvCanvas, this.cvCtx);
  }

  /**
   * Main animation loop: renders video frame mirrored + fits sunglasses onto eyes and nose bridge
   */
  private startRenderLoop() {
    const render = () => {
      if (!this.isRunning) return;
      this.animFrameId = requestAnimationFrame(render);

      if (!this.ctx || !this.videoEl || !this.canvasEl) return;
      if (this.videoEl.readyState < 2) return;

      // Camera drivers can change dimensions after startup or device rotation.
      // Keep the camera composite and tracker in the same pixel coordinate space.
      if (this.videoEl.videoWidth > 0 && this.videoEl.videoHeight > 0 &&
          (this.canvasEl.width !== this.videoEl.videoWidth || this.canvasEl.height !== this.videoEl.videoHeight)) {
        this.syncCanvasDimensions();
      }

      const cw = this.canvasEl.width;
      const ch = this.canvasEl.height;

      // 1. Draw mirrored camera stream (true mirror reflection)
      this.ctx.save();
      this.ctx.translate(cw, 0);
      this.ctx.scale(-1, 1);
      const cover = Math.max(cw / this.videoEl.videoWidth, ch / this.videoEl.videoHeight);
      const vw = this.videoEl.videoWidth * cover, vh = this.videoEl.videoHeight * cover;
      this.ctx.drawImage(this.videoEl, (cw - vw) / 2, (ch - vh) / 2, vw, vh);
      this.ctx.restore();

      // 2. Real-Time Face & Eye Landmark Alignment via Dual Engine
      const tracker = this.trackFaceFeatures();
      const badge = this.container?.querySelector('#lumen-face-badge');

      if (tracker && tracker.detected) {
        this.lastFaceSeen = performance.now();
        const fitLabel = !tracker.eyeSpan || this.frameGeom?.quality === 'approximate'
          ? 'Approximate fit' : 'Eyes tracked';
        if (badge && badge.textContent !== fitLabel) {
          badge.textContent = fitLabel;
          (badge as HTMLElement).style.background = 'rgba(16, 185, 129, 0.25)';
          (badge as HTMLElement).style.color = '#34d399';
        }

        const targetX = cw * tracker.centerX + this.userOffsetX;
        const targetY = ch * tracker.bridgeY + this.userOffsetY;
        const targetWidth = tracker.eyeSpan && this.frameGeom
          ? cw * tracker.eyeSpan * ((this.cutoutCanvas?.width || 1) / this.frameGeom.lensSpan) * this.userScale
          : cw * tracker.width * this.userScale;
        const targetRoll = tracker.rollRad;

        // 3. Smooth temporal interpolation: immediate snap on first face acquisition, then silky EMA tracking
        if (!this.hasFittedOnce) {
          this.smoothX = targetX;
          this.smoothY = targetY;
          this.smoothWidth = targetWidth;
          this.smoothRoll = targetRoll;
          this.hasFittedOnce = true;
        } else {
          const dist = Math.hypot(targetX - this.smoothX, targetY - this.smoothY);
          const lerpFactor = dist > 40 ? 0.65 : 0.45;
          this.smoothX += (targetX - this.smoothX) * lerpFactor;
          this.smoothY += (targetY - this.smoothY) * lerpFactor;
          this.smoothWidth += (targetWidth - this.smoothWidth) * lerpFactor;
          this.smoothRoll += (targetRoll - this.smoothRoll) * lerpFactor;
        }
      } else {
        if (performance.now() - this.lastFaceSeen > 350) this.hasFittedOnce = false;
        if (badge && badge.textContent !== 'Searching Face…') {
          badge.textContent = 'Searching Face…';
          (badge as HTMLElement).style.background = 'rgba(245, 158, 11, 0.20)';
          (badge as HTMLElement).style.color = '#f59e0b';
        }
      }

      // Composite actual WebGL meshes, never the source photograph.
      const overlay = this.landmarks.overlayBitmap;
      // A transferred bitmap from the previous camera orientation can still be
      // in flight. Wait for the matching one instead of distorting it for a frame.
      if (overlay && Math.abs(overlay.width / overlay.height - cw / ch) < 0.005) {
        this.ctx.save(); this.ctx.translate(cw, 0); this.ctx.scale(-1, 1);
        this.ctx.drawImage(overlay, 0, 0, cw, ch); this.ctx.restore();
      }
    };

    render();
  }

  /**
   * Adjusts the scale of the glasses frame
   */
  private adjustScale(delta: number) {
    this.userScale = Math.max(0.6, Math.min(1.6, this.userScale + delta));
    const valEl = this.container?.querySelector('#lumen-val-scale');
    if (valEl) valEl.textContent = `${Math.round(this.userScale * 100)}%`;
    this.syncCalibration();
  }

  /**
   * Adjusts the vertical offset (height on nose bridge)
   */
  private adjustOffsetY(delta: number) {
    this.userOffsetY += delta;
    this.syncCalibration();
  }

  /**
   * Resets calibration adjustments back to standard fit
   */
  private resetCalibration() {
    this.userScale = 1.0;
    this.userOffsetY = 0;
    this.userOffsetX = 0;
    this.hasFittedOnce = false;
    const valEl = this.container?.querySelector('#lumen-val-scale');
    if (valEl) valEl.textContent = '100%';
    this.syncCalibration();
  }

  private syncCalibration() {
    this.landmarks.setCalibration({
      scale: this.userScale,
      horizontalOffsetMm: -this.userOffsetX * 0.25,
      verticalOffsetMm: -this.userOffsetY * 0.25,
      depthOffsetMm: 0,
      ipdOffsetMm: 0,
    });
  }

  /**
   * Captures a high-resolution snapshot and initiates immediate download
   */
  private takeSnapshot() {
    if (!this.container) return;

    const flash = this.container.querySelector<HTMLElement>('#lumen-mirror-flash');
    if (flash) {
      flash.classList.add('lumen-flashing');
      setTimeout(() => flash.classList.remove('lumen-flashing'), 220);
    }

    if (this.remoteCamera) {
      this.landmarks.requestSnapshot()
        .then(url => this.triggerDownload(url))
        .catch(() => this.setStatus('Snapshot unavailable. Try again.'));
      return;
    }

    if (!this.canvasEl) return;

    const saveSnapshot = (overlayUrl?: string) => {
      const output = document.createElement('canvas');
      output.width = this.canvasEl!.width;
      output.height = this.canvasEl!.height;
      const ctx = output.getContext('2d');
      if (ctx) {
        ctx.drawImage(this.canvasEl!, 0, 0);
        if (overlayUrl) {
          const img = new Image();
          img.onload = () => {
            ctx.save();
            ctx.translate(output.width, 0);
            ctx.scale(-1, 1);
            ctx.drawImage(img, 0, 0, output.width, output.height);
            ctx.restore();
            this.triggerDownload(output.toDataURL('image/png'));
          };
          img.src = overlayUrl;
          return;
        }
      }
      this.triggerDownload(output.toDataURL('image/png'));
    };

    // Camera canvas already contains the overlay exactly once.
    saveSnapshot();
  }

  private triggerDownload(dataUrl: string) {
    const a = document.createElement('a');
    const frameName = (this.currentPayload?.title || 'sunglasses')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-');
    a.download = `lumen-${frameName}-tryon.png`;
    a.href = dataUrl;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  public toggleMinimize() {
    if (this.isMinimized) {
      this.expand();
    } else {
      this.minimize();
    }
  }

  public minimize() {
    if (!this.container) return;
    this.isMinimized = true;
    this.container.classList.add('lumen-minimized');
  }

  public expand() {
    if (!this.container) return;
    this.isMinimized = false;
    this.container.classList.remove('lumen-minimized');
  }

  public show() {
    if (!this.container) return;
    this.container.classList.add('lumen-mirror-visible');
  }

  /**
   * Completely closes the mirror and cleanly stops the camera hardware
   */
  public close() {
    this.cameraGeneration++;
    this.cameraStarting = null;
    this.stopPhotoLoop();
    this.cameraStatus = null;
    this.frameStatus = null;
    this.remoteCamera = false;
    this.landmarks.onCameraEnded = null;
    this.landmarks.onResult = null;
    this.landmarks.stopCamera();
    this.landmarks.setVisible(false);
    this.landmarks.close();
    this.frameRequest++;
    this.hasFittedOnce = false;
    this.isRunning = false;
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = 0;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }

    if (this.container) {
        this.container.remove();
        this.container = null;
        this.videoEl = null;
        this.canvasEl = null;
        this.ctx = null;
        this.cutoutCanvas = null;
        this.fallbackImage = null;
        this.cvCanvas = null;
        this.cvCtx = null;
        this.hasInitializedPose = false;
    }
  }
}

// Global Singleton Instance
export const inPageMirror = new InPageMirror();
