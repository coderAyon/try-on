import { cleanLensOccluders } from './cleanLensOccluders';
import { analyzeImageFront, type ImageLensRegion } from '../../../src/shared-ar/imageFrontAnalysis';
import { productCutout } from './productCutout';

export interface PreparedEyewear {
  canvas: HTMLCanvasElement;
  geometry: {
    bridge: { x: number; y: number };
    opticalPupilY: number;
    frontWidth: number;
    lensSpan: number;
    roll: number;
    /** Alpha describes the isolated product silhouette well enough for a 3D rim shell. */
    surfaceMaskReliable?: boolean;
    rearArmsSeparated?: boolean;
    templesEstimated?: boolean;
    lenses?: ImageLensRegion[];
    perspective?: 'unchanged' | 'estimated-projective' | 'estimated-pair-rectification';
    quality: 'detected' | 'approximate';
  };
}

type Peak = { x: number; y: number; r: number };

/**
 * Preserve the source front texture and use detected lens regions for fit
 * anchors. When the image does not expose two clear lens regions, retain the
 * selected cutout with conservative proportional anchors. Long product-shot
 * arms are removed only when the front lens cores provide strong evidence.
 */
export function prepareEyewear(image: HTMLImageElement | HTMLCanvasElement): PreparedEyewear {
  let source: HTMLCanvasElement;
  let cutoutWarning = false;
  let surfaceMaskReliable = false;
  let sourceHasAlpha = false;
  try {
    const cutout = productCutout(image);
    source = cutout;
    sourceHasAlpha = cutout.sourceHasAlpha;
    surfaceMaskReliable = cutout.cutoutApplied || cutout.sourceHasAlpha;
  } catch (error) {
    // Some valid product images have gradients/reflections that defeat automatic
    // background removal. Preserve the complete selected image instead of failing.
    if (!/No usable frame|background|cutout/i.test(String(error))) throw error;
    source = document.createElement('canvas');
    const width = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
    const height = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
    if (!width || !height) throw new Error('The selected image has no readable pixels.');
    const ratio = Math.min(1, 1200 / Math.max(width, height));
    source.width = Math.max(2, Math.round(width * ratio));
    source.height = Math.max(2, Math.round(height * ratio));
    source.getContext('2d')!.drawImage(image, 0, 0, source.width, source.height);
    cutoutWarning = true;
  }

  const w = source.width, h = source.height;
  if (w < 24 || h < 12) throw new Error('The selected image is too small to fit. Choose a larger product image.');
  const context = source.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The selected image could not be read by the browser.');
  const { data } = context.getImageData(0, 0, w, h);
  const levels: number[] = [];
  for (let p = 0; p < w * h; p += 4) {
    if (data[p * 4 + 3] > 100) levels.push(Math.max(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]));
  }
  if (!levels.length) throw new Error('The selected image is fully transparent. Choose a visible sunglasses image.');
  levels.sort((a, b) => a - b);
  const threshold = Math.min(220, Math.max(90, levels[Math.floor(levels.length * .3)] + 58));
  let translucentInterior = 0, visiblePixels = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 32) { visiblePixels++; if (data[i] < 240) translucentInterior++; }
  }
  const useSilhouette = sourceHasAlpha && translucentInterior > visiblePixels * .08;
  const findLensPair = (silhouetteMode: boolean): [Peak, Peak] | null => {
    const foreground = new Uint8Array(w * h);
    for (let p = 0; p < foreground.length; p++) {
      const i = p * 4;
      foreground[p] = Number(silhouetteMode
        ? data[i + 3] > 32
        : data[i + 3] > 100 && Math.max(data[i], data[i + 1], data[i + 2]) < threshold);
    }

    // Distance transform locates broad lens areas rather than narrow temples.
    const distance = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!foreground[p]) continue;
      distance[p] = Math.min(x ? distance[p - 1] + 1 : 1,
        y ? distance[p - w] + 1 : 1,
        x && y ? distance[p - w - 1] + Math.SQRT2 : 1);
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const p = y * w + x;
      if (!foreground[p]) continue;
      distance[p] = Math.min(distance[p], x + 1 < w ? distance[p + 1] + 1 : 1,
        y + 1 < h ? distance[p + w] + 1 : 1,
        x + 1 < w && y + 1 < h ? distance[p + w + 1] + Math.SQRT2 : 1);
    }
    const peaks: Peak[] = [];
    for (let n = 0; n < 10; n++) {
      let best: Peak = { x: 0, y: 0, r: 0 };
      for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
        const r = distance[y * w + x];
        if (r <= best.r || peaks.some(p => Math.hypot(x - p.x, y - p.y) < Math.max(5, p.r * 2.1))) continue;
        best = { x, y, r };
      }
      if (best.r < Math.max(4, Math.min(w, h) * .035)) break;
      peaks.push(best);
    }

    let found: [Peak, Peak] | null = null, bestScore = 0;
    for (let a = 0; a < peaks.length; a++) for (let b = a + 1; b < peaks.length; b++) {
      const p = peaks[a], q = peaks[b], dx = Math.abs(q.x - p.x), dy = Math.abs(q.y - p.y);
      const ratio = Math.min(p.r, q.r) / Math.max(p.r, q.r);
      if (ratio < .35 || dx < (p.r + q.r) * .7 || dx > w * .82 || dy > dx * .8) continue;
      const score = Math.min(p.r, q.r) * Math.sqrt(dx) * ratio / (1 + (dy / dx) ** 2 * 2);
      if (score > bestScore) { bestScore = score; found = p.x < q.x ? [p, q] : [q, p]; }
    }
    return found;
  };

  let pair = findLensPair(useSilhouette);
  // Bright/mirrored/clear-lens frames can miss the dark-pixel threshold even
  // after background removal; fall back to the cutout alpha silhouette.
  if ((!pair || pair[1].x - pair[0].x < w * .16) && !useSilhouette && surfaceMaskReliable) {
    pair = findLensPair(true);
  }

  if (!pair || pair[1].x - pair[0].x < w * .16) {
    return {
      canvas: source,
      geometry: {
        bridge: { x: w * .5, y: h * .43 }, opticalPupilY: h * .42,
        frontWidth: w, lensSpan: w * .46, roll: 0, surfaceMaskReliable, rearArmsSeparated: false, quality: 'approximate',
      },
    };
  }

  const [left, right] = pair;
  const dx = right.x - left.x, dy = right.y - left.y;
  const rawRoll = Math.atan2(dy, dx);
  const opticalSpan = Math.hypot(dx, dy);
  const rawBridge = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
  const rawOpticalY = rawBridge.y - (left.r + right.r) * .08;

  // Canonicalize a usable isolated product before 3D construction. Rotating
  // the pixels and their anchors together removes source-photo tilt once, so
  // head roll is driven only by the live face pose and never double-applied.
  let prepared = source;
  let bridge = rawBridge;
  let opticalPupilY = rawOpticalY;
  let roll = rawRoll;
  let templesEstimated = false;
  let rearArmsSeparated = false;
  let eyeCenters = [{ x: left.x, y: left.y }, { x: right.x, y: right.y }];
  if (!cutoutWarning && Math.abs(rawRoll) >= .025 && Math.abs(rawRoll) <= Math.atan(.8)) {
    const angle = -rawRoll;
    const rotated = document.createElement('canvas');
    rotated.width = Math.ceil(w * Math.abs(Math.cos(angle)) + h * Math.abs(Math.sin(angle)));
    rotated.height = Math.ceil(w * Math.abs(Math.sin(angle)) + h * Math.abs(Math.cos(angle)));
    const rotatedContext = rotated.getContext('2d');
    if (rotatedContext) {
      rotatedContext.translate(rotated.width / 2, rotated.height / 2);
      rotatedContext.rotate(angle);
      rotatedContext.drawImage(source, -w / 2, -h / 2);
      const transform = (point: { x: number; y: number }) => {
        const x = point.x - w / 2, y = point.y - h / 2;
        return {
          x: rotated.width / 2 + Math.cos(angle) * x - Math.sin(angle) * y,
          y: rotated.height / 2 + Math.sin(angle) * x + Math.cos(angle) * y,
        };
      };
      bridge = transform(rawBridge);
      opticalPupilY = transform({ x: rawBridge.x, y: rawOpticalY }).y;
      eyeCenters = eyeCenters.map(transform);

      // Trim rotation padding so the normalized 3D fit is based on the actual
      // frame pixels rather than transparent corners from the affine warp.
      const rotatedPixels = rotatedContext.getImageData(0, 0, rotated.width, rotated.height).data;
      let minX = rotated.width, minY = rotated.height, maxX = -1, maxY = -1;
      for (let y = 0; y < rotated.height; y++) for (let x = 0; x < rotated.width; x++) {
        if (rotatedPixels[(y * rotated.width + x) * 4 + 3] <= 20) continue;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      if (maxX > minX && maxY > minY) {
        const pad = Math.max(2, Math.round(Math.max(maxX - minX, maxY - minY) * .012));
        const x0 = Math.max(0, minX - pad), y0 = Math.max(0, minY - pad);
        const x1 = Math.min(rotated.width, maxX + pad + 1), y1 = Math.min(rotated.height, maxY + pad + 1);
        const leveled = document.createElement('canvas');
        leveled.width = x1 - x0; leveled.height = y1 - y0;
        leveled.getContext('2d')!.drawImage(rotated, x0, y0, leveled.width, leveled.height, 0, 0, leveled.width, leveled.height);
        bridge = { x: bridge.x - x0, y: bridge.y - y0 };
        opticalPupilY -= y0;
        eyeCenters = eyeCenters.map(point => ({ x: point.x - x0, y: point.y - y0 }));
        prepared = leveled;
        roll = 0;
      }
    }
  }

  // Reconstruct supported optical fronts semantically before destructive
  // legacy crops. All pixels, contours and anchors share the same projective warp.
  if (surfaceMaskReliable && !cutoutWarning && Math.abs(roll) < .025) {
    // Use original transparency as evidence, never inferred lens/background alpha.
    // This must run before semantic reconstruction, which returns immediately.
    if (useSilhouette) cleanLensOccluders(prepared, eyeCenters, opticalSpan);
    const front = analyzeImageFront(prepared, eyeCenters, opticalSpan);
    if (front) return {
      canvas: front.canvas,
      geometry: {
        bridge: front.bridge, opticalPupilY: front.opticalPupilY,
        frontWidth: front.canvas.width, lensSpan: front.lensSpan, roll: 0,
        surfaceMaskReliable: true, rearArmsSeparated: true, templesEstimated: true,
        lenses: front.lenses, perspective: front.perspective, quality: 'approximate',
      },
    };
  }

  // Product photos often contain long rear arms in the same plane as the
  // front. When those dominate the cutout bounds, keep a conservative front
  // region and rebuild the hidden arms as head-following 3D temples.
  // This leaves the complete front silhouette and its source pixels intact.
  if (!cutoutWarning) {
    const opticalBounds = estimateFrontBounds(prepared, bridge, opticalPupilY, opticalSpan);
    const longArmsLikely = opticalBounds !== null || prepared.width > opticalSpan * 2.15;
    const maxWidth = opticalSpan * 2.12;
    const fallbackLeft = bridge.x - maxWidth / 2;
    const fallbackRight = bridge.x + maxWidth / 2;
    const x0 = Math.max(0, Math.floor(opticalBounds?.left ?? fallbackLeft));
    const x1 = Math.min(prepared.width, Math.ceil(opticalBounds?.right ?? fallbackRight));
    const verticalLimit = Math.min(opticalSpan * .68, Math.max(opticalSpan * .55, Math.max(left.r, right.r) * 1.5));
    const y0 = Math.max(0, Math.floor(opticalPupilY - verticalLimit));
    const y1 = Math.min(prepared.height, Math.ceil(opticalPupilY + verticalLimit));
    if (longArmsLikely && x1 > x0 && y1 > y0 &&
        (x1 - x0 < prepared.width * .94 || y1 - y0 < prepared.height * .94)) {
      const oldWidth = prepared.width;
      const frontOnly = document.createElement('canvas');
      frontOnly.width = x1 - x0; frontOnly.height = y1 - y0;
      frontOnly.getContext('2d')!.drawImage(prepared, x0, y0, frontOnly.width, frontOnly.height, 0, 0, frontOnly.width, frontOnly.height);
      prepared = frontOnly;
      bridge.x -= x0;
      bridge.y -= y0;
      opticalPupilY -= y0;
      eyeCenters = eyeCenters.map(point => ({ x: point.x - x0, y: point.y - y0 }));
      templesEstimated = true;
      rearArmsSeparated = true;
    }
  }

  // Do not leave source-photo temples painted across the front mesh. A broad
  // lens-pair envelope removes only the clearly rearward/raised arm pixels;
  // the exact pixels inside the frame envelope remain untouched.
  if (rearArmsSeparated && surfaceMaskReliable) {
    removeRearArmPixels(prepared, eyeCenters, Math.hypot(dx, dy), rawRoll);
  }

  // Use original transparency as evidence; never infer an arm from dark tint alone.
  if (useSilhouette) cleanLensOccluders(prepared, eyeCenters, opticalSpan);

  const finalW = prepared.width;
  // A compact, isolated front-only product photo has no visible long arm tails
  // to reconstruct. Add conservative fitted temples so the try-on is still a
  // wearable frame rather than two lenses joined at the bridge. Keep this
  // explicitly approximate because their hidden length/curve is unknowable.
  if (!templesEstimated && surfaceMaskReliable && finalW / Math.max(1, Math.hypot(dx, dy)) <= 2.3) {
    templesEstimated = true;
  }
  return {
    canvas: prepared,
    geometry: {
      bridge, opticalPupilY, frontWidth: finalW, lensSpan: Math.hypot(dx, dy),
      roll, surfaceMaskReliable, rearArmsSeparated, templesEstimated,
      quality: cutoutWarning || templesEstimated || Math.min(left.r, right.r) / Math.max(left.r, right.r) < .65 || Math.abs(roll) > .025
        ? 'approximate' : 'detected',
    },
  };
}

/** Locate the dense front lens/rim region and reject thin arm extensions. */
function estimateFrontBounds(
  canvas: HTMLCanvasElement,
  bridge: { x: number; y: number },
  opticalY: number,
  lensSpan: number,
): { left: number; right: number } | null {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const band = Math.max(5, Math.round(lensSpan * .32));
  const density = new Uint16Array(canvas.width);
  for (let x = 0; x < canvas.width; x++) {
    for (let y = Math.max(0, Math.floor(opticalY - band)); y <= Math.min(canvas.height - 1, Math.ceil(opticalY + band)); y++) {
      if (data[(y * canvas.width + x) * 4 + 3] > 70) density[x]++;
    }
  }
  const leftCenter = bridge.x - lensSpan / 2;
  const rightCenter = bridge.x + lensSpan / 2;
  const peakIn = (center: number) => {
    let peak = 0;
    for (let x = Math.max(0, Math.floor(center - lensSpan * .3)); x <= Math.min(canvas.width - 1, Math.ceil(center + lensSpan * .3)); x++) {
      peak = Math.max(peak, density[x]);
    }
    return peak;
  };
  const peakLeft = peakIn(leftCenter), peakRight = peakIn(rightCenter);
  // Transparent/clear lenses do not provide enough interior evidence to
  // distinguish their thin rims from temples; preserve those photos intact.
  if (Math.min(peakLeft, peakRight) < Math.max(8, lensSpan * .075)) return null;
  const threshold = Math.max(5, Math.min(peakLeft, peakRight) * .18);
  const findEdge = (center: number, direction: -1 | 1) => {
    let lastStrong = center, weak = 0;
    const limit = lensSpan * .98;
    for (let x = Math.round(center); Math.abs(x - center) <= limit; x += direction) {
      if (x < 0 || x >= canvas.width) break;
      if (density[x] >= threshold) { lastStrong = x; weak = 0; }
      else if (++weak >= 5) break;
    }
    return lastStrong;
  };
  const leftEdge = findEdge(leftCenter, -1);
  const rightEdge = findEdge(rightCenter, 1);
  const padding = lensSpan * .18;
  const left = Math.max(0, leftEdge - padding);
  const right = Math.min(canvas.width, rightEdge + padding);
  if (right - left < lensSpan * 1.55 || right - left > canvas.width * .95) return null;
  // Only call these optical bounds when there is a real thin tail outside them.
  const tail = Math.max(left, canvas.width - right);
  return tail > lensSpan * .08 ? { left, right } : null;
}

/**
 * Remove projected rear temples from an isolated product cutout before the
 * image becomes the textured front surface. Filled lens interiors seed a
 * chamfer-distance mask that identifies raised strokes away from the front.
 * Clear-lens photos retain their exact cutout because their rims cannot seed
 * a reliable front/rear split.
 */
function removeRearArmPixels(
  canvas: HTMLCanvasElement,
  eyeCenters: Array<{ x: number; y: number }>,
  lensSpan: number,
  fallbackRoll: number,
): void {
  if (eyeCenters.length < 2 || lensSpan < 8) return;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = image;
  const [left, right] = eyeCenters;
  const center = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
  const measuredRoll = Math.atan2(right.y - left.y, right.x - left.x);
  const roll = Number.isFinite(measuredRoll) ? measuredRoll : fallbackRoll;
  const cosine = Math.cos(roll), sine = Math.sin(roll);
  const top = lensSpan * .50, bottom = lensSpan * .58;
  const halfEyeWidth = lensSpan * .59, bridgeHalfWidth = lensSpan * .27;
  const coreHalfWidth = lensSpan * .34, coreTop = lensSpan * .30, coreBottom = lensSpan * .32;
  const distance = new Float32Array(canvas.width * canvas.height);
  distance.fill(canvas.width + canvas.height);
  const corePixels = [0, 0];

  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const p = y * canvas.width + x, i = p * 4;
    if (data[i + 3] <= 70) continue;
    for (let eyeIndex = 0; eyeIndex < 2; eyeIndex++) {
      const eye = eyeCenters[eyeIndex];
      const ex = x - eye.x, ey = y - eye.y;
      const eu = ex * cosine + ey * sine;
      const ev = -ex * sine + ey * cosine;
      const vertical = ev < 0 ? coreTop : coreBottom;
      if ((eu / coreHalfWidth) ** 2 + (ev / vertical) ** 2 <= 1) {
        distance[p] = 0;
        corePixels[eyeIndex]++;
        break;
      }
    }
  }

  const filledLenses = corePixels.every(count => count >= Math.max(24, lensSpan * lensSpan * .08));
  if (filledLenses) {
    const diagonal = Math.SQRT2;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const p = y * canvas.width + x;
      if (distance[p] === 0) continue;
      let best = distance[p];
      if (x) best = Math.min(best, distance[p - 1] + 1);
      if (y) best = Math.min(best, distance[p - canvas.width] + 1);
      if (x && y) best = Math.min(best, distance[p - canvas.width - 1] + diagonal);
      if (x + 1 < canvas.width && y) best = Math.min(best, distance[p - canvas.width + 1] + diagonal);
      distance[p] = best;
    }
    for (let y = canvas.height - 1; y >= 0; y--) for (let x = canvas.width - 1; x >= 0; x--) {
      const p = y * canvas.width + x;
      let best = distance[p];
      if (x + 1 < canvas.width) best = Math.min(best, distance[p + 1] + 1);
      if (y + 1 < canvas.height) best = Math.min(best, distance[p + canvas.width] + 1);
      if (x + 1 < canvas.width && y + 1 < canvas.height) best = Math.min(best, distance[p + canvas.width + 1] + diagonal);
      if (x && y + 1 < canvas.height) best = Math.min(best, distance[p + canvas.width - 1] + diagonal);
      distance[p] = best;
    }
  }

  const dilation = lensSpan * .12;
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const p = y * canvas.width + x, i = p * 4;
    if (data[i + 3] <= 32) continue;
    const px = x - center.x, py = y - center.y;
    const u = px * cosine + py * sine;
    const v = -px * sine + py * cosine;
    const inBridge = Math.abs(u) <= bridgeHalfWidth && v >= -top * .36 && v <= bottom * .48;
    let inLensEnvelope = false;
    for (const eye of [left, right]) {
      const ex = x - eye.x, ey = y - eye.y;
      const eu = ex * cosine + ey * sine;
      const ev = -ex * sine + ey * cosine;
      const vertical = ev < 0 ? top : bottom;
      if ((Math.abs(eu) / halfEyeWidth) ** 4 + (Math.abs(ev) / vertical) ** 4 <= 1.28) {
        inLensEnvelope = true;
        break;
      }
    }
    if (!inBridge && !inLensEnvelope) {
      data[i + 3] = 0;
      continue;
    }

    // Only prune high pixels away from the detected lens cores; the source
    // front's colors and lower silhouette remain untouched.
    if (filledLenses && !inBridge && v < -lensSpan * .12 && distance[p] > dilation) data[i + 3] = 0;
  }
  context.putImageData(image, 0, 0);
}
