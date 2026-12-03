export interface SilhouettePoint { x: number; y: number }
export interface AlphaSilhouette {
  outline: SilhouettePoint[];
  holes: SilhouettePoint[][];
}

/**
 * Trace the main opaque product silhouette and enclosed transparent apertures
 * from an alpha mask. The bounded grid keeps one-time browser reconstruction
 * cheap while preserving enough contour detail for a beveled 3D backing.
 */
export function traceAlphaSilhouette(
  alpha: Uint8Array,
  width: number,
  height: number,
  maxSide = 256,
): AlphaSilhouette | null {
  if (width < 8 || height < 8 || alpha.length < width * height) return null;
  const step = Math.max(1, Math.ceil(Math.max(width, height) / maxSide));
  const cols = Math.ceil(width / step), rows = Math.ceil(height / step);
  const mask = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const sx = Math.min(width - 1, x * step + Math.floor(step / 2));
    const sy = Math.min(height - 1, y * step + Math.floor(step / 2));
    mask[y * cols + x] = alpha[sy * width + sx] >= 80 ? 1 : 0;
  }

  type Edge = { from: number; to: number; dir: number; used: boolean };
  const edges: Edge[] = [];
  const key = (x: number, y: number) => y * (cols + 1) + x;
  const add = (x0: number, y0: number, x1: number, y1: number, dir: number) => {
    edges.push({ from: key(x0, y0), to: key(x1, y1), dir, used: false });
  };
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const p = y * cols + x;
    if (!mask[p]) continue;
    if (!y || !mask[p - cols]) add(x, y, x + 1, y, 0);
    if (x === cols - 1 || !mask[p + 1]) add(x + 1, y, x + 1, y + 1, 1);
    if (y === rows - 1 || !mask[p + cols]) add(x + 1, y + 1, x, y + 1, 2);
    if (!x || !mask[p - 1]) add(x, y + 1, x, y, 3);
  }
  if (edges.length < 24) return null;

  const outgoing = new Map<number, number[]>();
  for (let i = 0; i < edges.length; i++) {
    const bucket = outgoing.get(edges[i].from) ?? [];
    bucket.push(i); outgoing.set(edges[i].from, bucket);
  }
  const loops: Array<{ points: SilhouettePoint[]; area: number }> = [];
  const pointAt = (vertex: number) => ({
    x: (vertex % (cols + 1)) * step,
    y: Math.floor(vertex / (cols + 1)) * step,
  });
  for (let start = 0; start < edges.length; start++) {
    if (edges[start].used) continue;
    const points: SilhouettePoint[] = [];
    let current = start, guard = 0;
    while (!edges[current].used && guard++ <= edges.length + 1) {
      const edge = edges[current]; edge.used = true;
      points.push(pointAt(edge.from));
      if (edge.to === edges[start].from) break;
      const candidates = (outgoing.get(edge.to) ?? []).filter(i => !edges[i].used);
      if (!candidates.length) break;
      // Keep foreground on the right while resolving diagonal pixel contacts.
      const priority = (turn: number) => turn === 1 ? 0 : turn === 0 ? 1 : turn === 3 ? 2 : 3;
      current = candidates.sort((a, b) =>
        priority((edges[a].dir - edge.dir + 4) % 4) - priority((edges[b].dir - edge.dir + 4) % 4))[0];
    }
    if (points.length < 8 || guard > edges.length + 1) continue;
    const simplified = simplifyOrthogonal(points);
    const area = polygonArea(simplified);
    if (Math.abs(area) >= step * step * 12) loops.push({ points: simplified, area });
  }
  if (!loops.length) return null;
  loops.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const outline = loops[0];
  const holes = loops.slice(1).filter(loop =>
    Math.abs(loop.area) >= step * step * 20 &&
    Math.sign(loop.area) !== Math.sign(outline.area) &&
    pointInPolygon(loop.points[0], outline.points));
  const normalizedOutline = normalizeWinding(outline.points, true);
  return {
    outline: normalizedOutline.map(p => ({ x: Math.min(width, p.x), y: Math.min(height, p.y) })),
    holes: holes.map(loop => normalizeWinding(loop.points, false)
      .map(p => ({ x: Math.min(width, p.x), y: Math.min(height, p.y) }))),
  };
}

function polygonArea(points: SilhouettePoint[]) {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function normalizeWinding(points: SilhouettePoint[], positive: boolean) {
  return (polygonArea(points) > 0) === positive ? points : [...points].reverse();
}

function pointInPolygon(point: SilhouettePoint, polygon: SilhouettePoint[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) &&
        point.x < (b.x - a.x) * (point.y - a.y) / ((b.y - a.y) || 1e-8) + a.x) inside = !inside;
  }
  return inside;
}

function simplifyOrthogonal(points: SilhouettePoint[]) {
  return points.filter((point, i) => {
    const previous = points[(i + points.length - 1) % points.length];
    const next = points[(i + 1) % points.length];
    return (point.x - previous.x) * (next.y - point.y) !== (point.y - previous.y) * (next.x - point.x);
  });
}
