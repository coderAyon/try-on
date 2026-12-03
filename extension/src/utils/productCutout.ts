/**
 * Keep the opaque product, not its semitransparent studio reflection.
 * Background-coloured holes are removed too (a border-only flood misses the
 * enclosed white region between a nose bridge and a touching reflection).
 */
export function productCutout(image: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement & {
  sourceHasAlpha: boolean;
  cutoutApplied: boolean;
} {
  const naturalW = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
  const naturalH = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
  if (!naturalW || !naturalH) throw new Error('Empty product image');
  const scale = Math.min(1, 1200 / Math.max(naturalW, naturalH));
  const canvas = document.createElement('canvas');
  const w = canvas.width = Math.round(naturalW * scale);
  const h = canvas.height = Math.round(naturalH * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h);
  const d = pixels.data;
  let transparent = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 30) transparent++;
  const hasAlpha = transparent > w * h * 0.03;
  // Infer the background from repeated perimeter colours. Four corner pixels
  // can belong to rounded thumbnail borders, a logo, or a temple at the edge;
  // using them as a palette erased dark rims throughout otherwise pink/white
  // product photos. Retain separate dominant clusters for checkerboards.
  const clusters: Array<{ color: number[]; count: number }> = [];
  for (let i = 0; i < 64; i++) {
    const t = .1 + .8 * i / 63;
    const x = Math.round((w - 1) * t), y = Math.round((h - 1) * t);
    for (const p of [x, (h - 1) * w + x, y * w, y * w + w - 1]) {
      if (d[p * 4 + 3] < 200) continue;
      const color = [d[p * 4], d[p * 4 + 1], d[p * 4 + 2]];
      let nearest: typeof clusters[number] | undefined, distance = 40;
      for (const cluster of clusters) {
        const delta = Math.hypot(...color.map((v, k) => v - cluster.color[k]));
        if (delta < distance) { distance = delta; nearest = cluster; }
      }
      if (nearest) {
        nearest.count++;
        nearest.color = nearest.color.map((v, k) => v + (color[k] - v) / nearest!.count);
      } else clusters.push({ color, count: 1 });
    }
  }
  clusters.sort((a, b) => b.count - a.count);
  const sampleCount = clusters.reduce((sum, cluster) => sum + cluster.count, 0);
  const backgrounds = clusters.filter(cluster => cluster.count >= Math.max(sampleCount * .12, (clusters[0]?.count || 0) * .25))
    .slice(0, 3).map(cluster => cluster.color);
  // Transparent inputs already have their own mask; this is only used for
  // contrast measurements when no opaque perimeter sample is available.
  if (!backgrounds.length) backgrounds.push(clusters[0]?.color || [255, 255, 255]);
  const backgroundDistance = (p: number) => Math.min(...backgrounds.map(bg =>
    Math.hypot(d[p * 4] - bg[0], d[p * 4 + 1] - bg[1], d[p * 4 + 2] - bg[2])));

  if (!hasAlpha) {
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    // Remove large matching regions, including enclosed nose/temple gaps.
    // Small highlights on rims remain intact.
    for (let start = 0; start < visited.length; start++) {
      if (visited[start] || backgroundDistance(start) > 70) continue;
      let head = 0, tail = 1, touchesEdge = false;
      queue[0] = start; visited[start] = 1;
      while (head < tail) {
        const p = queue[head++], x = p % w, y = Math.floor(p / w);
        if (!x || x === w - 1 || !y || y === h - 1) touchesEdge = true;
        for (const n of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y ? p - w : -1, y < h - 1 ? p + w : -1]) {
          if (n >= 0 && !visited[n] && backgroundDistance(n) <= 70) {
            visited[n] = 1; queue[tail++] = n;
          }
        }
      }
      if (touchesEdge || tail > Math.max(24, w * h * 0.001)) {
        for (let i = 0; i < tail; i++) d[queue[i] * 4 + 3] = 0;
      }
    }
  }

  // Strong pixels distinguish the solid rims from the pale reflection even
  // where the reflection touches both lenses (there need not be an empty row).
  const strong = new Uint8Array(w * h);
  const rows = new Uint32Array(h);
  for (let p = 0; p < strong.length; p++) {
    if (d[p * 4 + 3] > 220 && (hasAlpha || backgroundDistance(p) > 150)) {
      strong[p] = 1; rows[Math.floor(p / w)]++;
    }
  }
  let peak = 0;
  for (let y = 0; y < h; y++) if (rows[y] > rows[peak]) peak = y;
  const minimum = Math.max(3, rows[peak] * 0.045);
  let bottom = h - 1, gap = 0;
  for (let y = peak + 1; y < h; y++) {
    gap = rows[y] < minimum ? gap + 1 : 0;
    if (gap >= Math.max(2, Math.round(h * 0.006))) {
      bottom = y - gap + 2;
      break;
    }
  }
  // Ignore tiny disconnected artefacts above the product as well.
  let top = peak;
  while (top > 0 && rows[top - 1] >= minimum) top--;
  top = Math.max(0, top - 2);
  // Sparse strong pixels (clear/white frames) do not justify a contrast crop.
  if (rows[peak] < w * 0.15) { top = 0; bottom = h - 1; }
  // A sloping product front needs a per-column lower boundary. A global row
  // crop leaves the left-lens reflection whenever the right lens extends
  // farther down. Keep pale highlights inside the solid product, but remove
  // low-contrast pixels beneath its nearest strongly supported lower edge.
  const solidBottom = new Int32Array(w).fill(-1);
  let strongCount = 0;
  if (!hasAlpha && rows[peak] >= w * .15) {
    for (let y = top; y <= bottom; y++) for (let x = 0; x < w; x++) {
      if (strong[y * w + x]) { solidBottom[x] = y; strongCount++; }
    }
  }
  const supportedBottom = new Int32Array(w).fill(-1);
  const radius = Math.max(2, Math.round(w * .008));
  if (strongCount > w * h * .035) {
    for (let x = 0; x < w; x++) {
      for (let nx = Math.max(0, x - radius); nx <= Math.min(w - 1, x + radius); nx++) {
        supportedBottom[x] = Math.max(supportedBottom[x], solidBottom[nx]);
      }
    }
  }
  let left = w, right = -1, first = h, last = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (y < top || y > bottom) d[p * 4 + 3] = 0;
    if (supportedBottom[x] >= 0 && y > supportedBottom[x] + 2 && backgroundDistance(p) < 150) d[p * 4 + 3] = 0;
    if (d[p * 4 + 3] > 25) {
      left = Math.min(left, x); right = Math.max(right, x);
      first = Math.min(first, y); last = Math.max(last, y);
    }
  }
  if (right <= left || last <= first) throw new Error('No usable frame in product image');
  ctx.putImageData(pixels, 0, 0);
  const out = document.createElement('canvas');
  out.width = right - left + 1; out.height = last - first + 1;
  out.getContext('2d')!.drawImage(canvas, left, first, out.width, out.height, 0, 0, out.width, out.height);
  return Object.assign(out, { sourceHasAlpha: hasAlpha, cutoutApplied: !hasAlpha });
}
