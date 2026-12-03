import { createFaceDetector } from '../../../src/utils/faceDetector';
import { TrackerScene } from './trackerScene';
import type { EyewearCalibration } from '../../../src/shared-ar/EyewearFittingEngine';
import { LocalOpticalProcessor } from '../vision/localOpticalProcessor';

let connected = false;
window.addEventListener('message', async event => {
  if (connected || event.source !== parent || event.data?.type !== 'lumen-tracker-connect' || !event.ports[0]) return;
  connected = true;
  const port = event.ports[0];
  try {
    let currentCalibration: EyewearCalibration = {};
    let reconstructionMs = 0;
    let processing = 'idle';
    let modelEpoch = 0;
    const opticalProcessor = new LocalOpticalProcessor();
    const scene = await TrackerScene.create();
    const tracker = await createFaceDetector('VIDEO', 1, '../tracking', 'CPU');
    window.addEventListener('pagehide', () => { stopOwnCamera(); tracker.close(); opticalProcessor.dispose(); }, { once: true });

    let cameraVideo: HTMLVideoElement | null = null;
    let cameraStream: MediaStream | null = null;
    let cancelCameraFrame: (() => void) | null = null;
    let cameraStarting = false;
    let cameraEpoch = 0;
    let releasePendingCamera: (() => void) | null = null;

    const buildResult = (face: any, width: number, height: number) => {
      if (!face) return null;
      // Iris centres when present; eye corners remain stable during blinks.
      const eye = (iris: number, a: number, b: number) => face[iris] || {
        x: (face[a].x + face[b].x) / 2,
        y: (face[a].y + face[b].y) / 2,
      };
      const eyes = [eye(468, 33, 133), eye(473, 362, 263)]
        .map(p => ({ x: 1 - p.x, y: p.y })).sort((a, b) => a.x - b.x);
      const dx = (eyes[1].x - eyes[0].x) * width;
      const dy = (eyes[1].y - eyes[0].y) * height;
      return {
        detected: true,
        centerX: (eyes[0].x + eyes[1].x) / 2,
        bridgeY: (eyes[0].y + eyes[1].y) / 2,
        width: Math.hypot(dx, dy) * 2.25 / width,
        eyeSpan: Math.hypot(dx, dy) / width,
        rollRad: Math.atan2(dy, dx),
        confidence: 1,
      };
    };

    const acquireCamera = async (cancelled: () => boolean): Promise<MediaStream> => {
      const md = navigator.mediaDevices;
      if (!md?.getUserMedia) throw new DOMException('Camera API is not available.', 'SecurityError');
      const ensureCurrent = () => {
        if (cancelled()) throw new DOMException('Camera startup was cancelled.', 'AbortError');
      };
      ensureCurrent();
      try {
        return await md.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      } catch (error: any) {
        ensureCurrent();
        if (!['NotReadableError', 'AbortError', 'OverconstrainedError'].includes(error?.name)) throw error;
        await new Promise(resolve => setTimeout(resolve, 300));
        ensureCurrent();
        try {
          return await md.getUserMedia({ video: true, audio: false });
        } catch (retryError: any) {
          ensureCurrent();
          if (!['NotReadableError', 'AbortError', 'OverconstrainedError'].includes(retryError?.name)) throw retryError;
          const cameras = (await md.enumerateDevices()).filter(device => device.kind === 'videoinput');
          let lastError = retryError;
          for (const camera of cameras) {
            ensureCurrent();
            try {
              return await md.getUserMedia({ video: { deviceId: { exact: camera.deviceId } }, audio: false });
            } catch (deviceError) { lastError = deviceError; }
          }
          throw lastError;
        }
      }
    };

    function stopOwnCamera() {
      // Invalidate unresolved permission/play promises as well as callbacks
      // belonging to the currently committed stream.
      cameraEpoch++;
      releasePendingCamera?.();
      releasePendingCamera = null;
      cancelCameraFrame?.();
      cancelCameraFrame = null;
      cameraStarting = false;
      if (cameraVideo) {
        cameraVideo.pause();
        cameraVideo.srcObject = null;
        cameraVideo.remove();
        cameraVideo = null;
      }
      cameraStream?.getTracks().forEach(track => track.stop());
      cameraStream = null;
    }

    const startOwnCamera = async () => {
      if (cameraStarting) return;
      if (cameraStream) {
        port.postMessage({ type: 'camera_started', width: cameraVideo?.videoWidth || 640, height: cameraVideo?.videoHeight || 480 });
        return;
      }
      cameraStarting = true;
      const epoch = ++cameraEpoch;
      let pendingStream: MediaStream | null = null;
      let pendingVideo: HTMLVideoElement | null = null;
      const releasePending = () => {
        if (releasePendingCamera === releasePending) releasePendingCamera = null;
        if (pendingVideo) {
          pendingVideo.pause();
          pendingVideo.srcObject = null;
          pendingVideo.remove();
          pendingVideo = null;
        }
        pendingStream?.getTracks().forEach(track => track.stop());
        pendingStream = null;
      };
      releasePendingCamera = releasePending;
      try {
        const stream = await acquireCamera(() => epoch !== cameraEpoch);
        pendingStream = stream;
        if (epoch !== cameraEpoch) { releasePending(); return; }
        const video = document.createElement('video');
        pendingVideo = video;
        video.muted = true;
        video.autoplay = true;
        video.playsInline = true;
        video.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transform:scaleX(-1);z-index:0;pointer-events:none;';
        document.body.insertBefore(video, document.body.firstChild);
        video.srcObject = stream;
        await video.play();
        if (epoch !== cameraEpoch) { releasePending(); return; }
        cameraStream = stream;
        cameraVideo = video;
        releasePendingCamera = null;
        pendingStream = null;
        pendingVideo = null;
        cameraStarting = false;
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (cameraStream !== stream) return;
          stopOwnCamera();
          port.postMessage({ type: 'camera_ended' });
        }, { once: true });
        port.postMessage({ type: 'camera_started', width: video.videoWidth || 640, height: video.videoHeight || 480 });
        let lastVideoTime = -1;
        const schedule = () => {
          // Follow decoded camera frames; a post-inference timer compounds
          // detector cost and limits a 30 FPS camera to roughly 10–13 FPS.
          if (typeof video.requestVideoFrameCallback === 'function') {
            const id = video.requestVideoFrameCallback(tick);
            cancelCameraFrame = () => video.cancelVideoFrameCallback(id);
          } else {
            const id = requestAnimationFrame(tick);
            cancelCameraFrame = () => cancelAnimationFrame(id);
          }
        };
        const tick = () => {
          if (!cameraVideo || cameraStream !== stream) return;
          if (cameraVideo.readyState >= 2 && cameraVideo.currentTime !== lastVideoTime) {
            lastVideoTime = cameraVideo.currentTime;
            try {
              const now = performance.now();
              const width = cameraVideo.videoWidth || 640;
              const height = cameraVideo.videoHeight || 480;
              const face = tracker.detectForVideo(cameraVideo, now).faceLandmarks[0];
              scene.update(face, width, height, now, currentCalibration);
              port.postMessage({ type: 'result', result: buildResult(face, width, height) });
            } catch (error) {
              console.warn('[Lumen tracker] Extension camera frame failed', error);
            }
          }
          schedule();
        };
        schedule();
      } catch (error: any) {
        // getUserMedia may have opened the device before play() fails. The
        // regular stop helper only knows committed streams, so release this
        // pending stream explicitly before reporting failure/retrying.
        releasePending();
        // A cancelled startup can fail after its replacement is running.
        // Its own pending resources are released above; the newer camera and
        // its permission/status state belong to that newer epoch.
        if (epoch !== cameraEpoch) return;
        stopOwnCamera();
        port.postMessage({
          type: 'camera_error',
          name: error?.name || 'NotReadableError',
          message: error?.message || String(error),
        });
      }
    };

    port.onmessage = async ({ data }) => {
      if (!data) return;
      if (data.type === 'validate_pose' && new URLSearchParams(location.search).has('validate3d')) {
        const pose = scene.update(data.landmarks, data.width, data.height, data.now, data.calibration);
        const depthMeshes = scene.scene.scene.children.filter((object: any) => object.material?.colorWrite === false);
        if (data.occlusion === false) depthMeshes.forEach(object => object.visible = false);
        scene.render(data.now);
        port.postMessage({ type: 'validated_pose', position: scene.root.position.toArray(),
          quaternion: scene.root.quaternion.toArray(), scale: scene.root.scale.x,
          visible: scene.root.visible, detected: !!pose,
          snapshot: data.snapshot ? scene.renderer.domElement.toDataURL() : undefined });
        if (pose) depthMeshes.forEach(object => object.visible = true);
        return;
      }
      if (data.type === 'clear_model') { modelEpoch++; opticalProcessor.cancel(); scene.scene.clearModel(); return; }

      if (data.type === 'camera_start') { void startOwnCamera(); return; }
      if (data.type === 'camera_stop') { stopOwnCamera(); return; }

      if (data.type === 'calibration') {
        currentCalibration = { ...currentCalibration, ...data.fit };
        return;
      }

      if (data.type === 'snapshot') {
        try {
          let dataUrl: string;
          if (cameraVideo && cameraStream) {
            const width = cameraVideo.videoWidth || 640;
            const height = cameraVideo.videoHeight || 480;
            const frame = document.createElement('canvas');
            frame.width = width;
            frame.height = height;
            const ctx = frame.getContext('2d')!;
            ctx.save(); ctx.translate(width, 0); ctx.scale(-1, 1);
            ctx.drawImage(cameraVideo, 0, 0, width, height);
            ctx.restore();
            scene.render(performance.now());
            ctx.save(); ctx.translate(width, 0); ctx.scale(-1, 1);
            ctx.drawImage(scene.canvas, 0, 0, width, height);
            ctx.restore();
            dataUrl = frame.toDataURL('image/png');
          } else {
            dataUrl = scene.getSnapshotDataUrl();
          }
          port.postMessage({ type: 'snapshot_result', dataUrl });
        } catch (err) {
          port.postMessage({ type: 'error', error: String(err) });
        }
        return;
      }

      if (data.type === 'set_model') {
        const epoch = ++modelEpoch;
        opticalProcessor.cancel();
        try {
          if (data.spec) {
            await scene.loadGlb(data.spec);
          } else {
            throw new Error('A selected model is required; stock fallback is disabled');
          }
          if (epoch === modelEpoch) port.postMessage({ type: 'model_loaded', requestId: data.requestId, success: true });
        } catch (err) {
          port.postMessage({ type: 'model_loaded', requestId: data.requestId, success: false, error: String(err) });
        }
        return;
      }

      if (data.type === 'set_image_model') {
        const epoch = ++modelEpoch;
        try {
          if (!data.imageBitmap || !data.geometry) throw new Error('The selected image or its fit anchors were missing.');
          const began = performance.now();
          const canvas = document.createElement('canvas');
          canvas.width = data.imageBitmap.width; canvas.height = data.imageBitmap.height;
          canvas.getContext('2d')!.drawImage(data.imageBitmap, 0, 0);
          // Load the deterministic 3D model right away so the glasses appear on
          // the face immediately while optional local AI lens refinement runs.
          scene.loadFromImageCutout(canvas, data.geometry, data.id || 'product-image');
          processing = 'local-ai-preparing';
          try {
            const prepared = await opticalProcessor.prepare(canvas, data.geometry);
            if (epoch !== modelEpoch) return;
            scene.loadFromImageCutout(prepared.canvas, prepared.geometry, data.id || 'product-image');
            processing = prepared.processing;
          } catch (aiError) {
            if (epoch !== modelEpoch) return;
            console.warn('[Lumen tracker] AI refinement unavailable; keeping immediate 3D cutout model:', aiError);
            processing = 'fallback-geometry';
          }
          reconstructionMs = performance.now() - began;
          port.postMessage({ type: 'model_loaded', requestId: data.requestId, success: true, processing });
        } catch (err) {
          if (epoch === modelEpoch) port.postMessage({ type: 'model_loaded', requestId: data.requestId, success: false, error: String(err) });
        } finally {
          data.imageBitmap?.close();
        }
        return;
      }

      if (data.type === 'resize') {
        if (data.width && data.height) {
          scene.resize(data.width, data.height, data.pixelRatio || window.devicePixelRatio);
        }
        return;
      }

      if (data.type !== 'frame' || !data.bitmap) return;
      const bitmap: ImageBitmap = data.bitmap;
      try {
        const began = performance.now();
        const face = tracker.detectForVideo(bitmap, began).faceLandmarks[0];
        const inferenceMs = performance.now() - began;
        const pose = scene.update(face, bitmap.width, bitmap.height, performance.now(), currentCalibration);
        scene.render();

        let result = null;
        if (face) {
          result = buildResult(face, bitmap.width, bitmap.height);
        }

        const overlay = await createImageBitmap(scene.renderer.domElement);
        port.postMessage({
          type: 'result',
          overlay,
          result,
          landmarks: new URLSearchParams(location.search).has('validate3d') ? face : undefined,
          validation3d: {
            visible: scene.root.visible,
            quaternion: pose?.quaternion.toArray(),
            position: scene.root.position.toArray(),
            scale: scene.root.scale.x,
            triangles: scene.renderer.info.render.triangles,
            geometries: scene.renderer.info.memory.geometries,
            inferenceMs,
            reconstructionMs,
            processing,
          },
        }, [overlay]);
      } catch (error) {
        port.postMessage({ type: 'error', error: String(error) });
      } finally {
        bitmap.close();
      }
    };

    port.postMessage({ type: 'ready' });
  } catch (error) {
    port.postMessage({ type: 'error', error: String(error) });
  }
});
