import * as THREE from 'three';
import faceTriangles from '../../public/tracking/face-triangles.json';

// Interpolate MediaPipe's measured surface between landmarks: a thin bridge
// can cross a triangle without
// touching any of its three vertices. Include the nasal sidewalls as well as
// the centre ridge, where the back of real bridge/pad geometry can penetrate.
const TRIANGLES = Array.from({ length: faceTriangles.length / 3 }, (_, i) => faceTriangles.slice(i * 3, i * 3 + 3));

/** Read-only collision proxy of the actual central frame. No model deformation,
 * mesh-name assumptions, or replacement materials are involved. */
export class NasalContactSurface {
  private readonly samples: THREE.Vector3[];
  constructor(geometries: THREE.BufferGeometry[], eyeDistance: number, frontDepth: number) {
    const cells = new Map<string, THREE.Vector3>();
    const cell = Math.max(.005, eyeDistance / 64);
    const limit = eyeDistance * .25;
    const add = (x: number, y: number, z: number) => {
      if (Math.abs(x) > limit || Math.abs(y) > eyeDistance * .4 || z < frontDepth) return;
      const key = `${Math.round(x / cell)},${Math.round(y / cell)}`;
      const previous = cells.get(key);
      // The skin must remain behind the back surface of solid frame material.
      if (!previous || z < previous.z) cells.set(key, new THREE.Vector3(x, y, z));
    };
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (const geometry of geometries) {
      if (geometry.userData.nasalContact === false) continue;
      const p = geometry.getAttribute('position'), index = geometry.index;
      for (let i = 0; i < p.count; i++) add(p.getX(i), p.getY(i), p.getZ(i));
      // Subdivide coarse faces too, so a low-poly bridge is not judged only at
      // its endpoints. This proxy is built once, outside the camera loop.
      for (let i = 0; i + 2 < (index?.count ?? p.count); i += 3) {
        a.fromBufferAttribute(p, index ? index.getX(i) : i);
        b.fromBufferAttribute(p, index ? index.getX(i + 1) : i + 1);
        c.fromBufferAttribute(p, index ? index.getX(i + 2) : i + 2);
        if (Math.min(a.x, b.x, c.x) > limit || Math.max(a.x, b.x, c.x) < -limit || Math.max(a.z, b.z, c.z) < frontDepth) continue;
        const steps = Math.min(24, Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / cell)));
        for (let u = 0; u <= steps; u++) for (let v = 0; v <= steps - u; v++) {
          const wa = u / steps, wb = v / steps, wc = 1 - wa - wb;
          add(a.x * wa + b.x * wb + c.x * wc, a.y * wa + b.y * wb + c.y * wc, a.z * wa + b.z * wb + c.z * wc);
        }
      }
    }
    this.samples = [...cells.values()];
  }

  clearance(surface: THREE.Vector3[], localOrigin: THREE.Vector3, scale: number, eyeSpan: number): number {
    if (!surface || surface.length < 468 || scale <= 0 || eyeSpan <= 0) return 0;
    const triangles = TRIANGLES.map(([i, j, k]) => [surface[i], surface[j], surface[k]])
      .filter(points => Math.min(...points.map(p => p.x)) <= .28 && Math.max(...points.map(p => p.x)) >= -.28 &&
        Math.min(...points.map(p => p.y)) <= .12 && Math.max(...points.map(p => p.y)) >= -.4);
    const ratio = scale / eyeSpan;
    let clearance = 0;
    for (const sample of this.samples) {
      const x = (localOrigin.x / eyeSpan) + sample.x * ratio;
      const y = (localOrigin.y / eyeSpan) + sample.y * ratio;
      const z = (localOrigin.z / eyeSpan) + sample.z * ratio;
      if (Math.abs(x) > .28 || y < -.4 || y > .12) continue;
      for (const [a, b, c] of triangles) {
        const denominator = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
        if (Math.abs(denominator) < 1e-8) continue;
        const u = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / denominator;
        const v = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / denominator;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const skin = u * a.z + v * b.z + (1 - u - v) * c.z;
        // Half a millimetre of separation at a nominal 63 mm pupil spacing.
        clearance = Math.max(clearance, (skin + .008 - z) * eyeSpan);
      }
    }
    return Math.max(0, clearance);
  }
}
