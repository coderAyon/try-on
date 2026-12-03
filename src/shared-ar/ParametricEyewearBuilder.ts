import * as THREE from 'three';
import { traceAlphaSilhouette } from './alphaSilhouette';
import { createImageRimLayer, type ImageLensRegion } from './imageFrontAnalysis';
import { buildImageTemple } from './imageTemples';
export interface EyewearGeometryInput {
  bridge: { x: number; y: number }; opticalPupilY: number; surfaceMaskReliable?: boolean;
  frontWidth: number; lensSpan: number; roll?: number; templesEstimated?: boolean; quality?: 'detected' | 'approximate';
  lenses?: ImageLensRegion[];
  perspective?: 'unchanged' | 'estimated-projective' | 'estimated-pair-rectification';
  /** Internal reconstruction hint; retains source-derived arm dimensions. */
  templeLenses?: ImageLensRegion[];
  neuralRefinement?: { method: string; scores: number[] };
}
export interface ParametricEyewearOptions {
  canvas: HTMLCanvasElement; geometry: EyewearGeometryInput; id?: string; frameColor?: string;
}
export function buildParametricEyewear3D(options: ParametricEyewearOptions) {
  const { canvas, geometry } = options;
  if (canvas.width < 2 || canvas.height < 2) throw new Error('Choose a clear, frontal product image');
  if (geometry.lenses?.length === 2) return buildSemanticImageEyewear(options);
  // Preserve the detected product front as a texture, but put it on a curved,
  // physically shaded mesh. When rear arms were separated during preparation,
  // rebuild them as 3D temples so they follow the face rig instead of remaining
  // printed on the front plane.
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const scale = 8.8 / canvas.width;
  const centerX = geometry.bridge.x;
  const centerY = geometry.opticalPupilY;
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  const contourSurface = geometry.surfaceMaskReliable ? buildTexturedContourSurface(canvas, geometry) : null;
  const surface = contourSurface ?? new THREE.PlaneGeometry(width, height, 64, 32);
  // The front layer carries alpha-cutout pixels. Its triangles can span empty
  // space at the nose; collision must use the solid rims/volume/lenses instead.
  surface.userData.nasalContact = false;
  const positions = surface.getAttribute('position');
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    // Ergonomic front wrap plus a shallow lens crown gives the image a real
    // face-following surface rather than a flat sticker plane.
    const y = contourSurface ? positions.getY(i) : positions.getY(i) - (canvas.height / 2 - centerY) * scale;
    const normalizedX = x / Math.max(.01, width / 2);
    const lensCrown = Math.exp(-((Math.abs(normalizedX) - .48) ** 2) / .09) * Math.exp(-(y * y) / 2.8) * .045;
    positions.setZ(i, -(x * x) / 36 + lensCrown);
    if (!contourSurface) {
      positions.setX(i, x + (canvas.width / 2 - centerX) * scale);
      positions.setY(i, positions.getY(i) - (canvas.height / 2 - centerY) * scale);
    }
  }
  surface.computeVertexNormals();
  const material = new THREE.MeshPhysicalMaterial({
    map: texture, color: 0xffffff, transparent: true, alphaTest: 0.025, depthWrite: true,
    side: THREE.DoubleSide, toneMapped: false, roughness: .42, metalness: .035,
    clearcoat: .28, clearcoatRoughness: .2,
  });
  material.userData.ownedTexture = texture;
  const front = new THREE.Mesh(surface, material);
  // EyewearRig uses this name to retain the source surface in its fitting bounds.
  front.name = 'custom-frame-front';
  front.renderOrder = 3;
  front.frustumCulled = false;
  const group = new THREE.Group();
  // All image paths share the same optical coordinate system. Detection may
  // fall back for clear lenses or unusual rims; that must not enable the CAD
  // bridge widening pass and change the selected product's design.
  group.userData.preserveImageProportions = true;
  group.userData.bridgeExpansion = 0;
  const shell = options.geometry.surfaceMaskReliable ? buildSilhouetteShell(canvas, geometry, options.frameColor) : null;
  if (shell) group.add(shell);
  group.add(front);
  const contacts = geometry.surfaceMaskReliable ? measureHingeContacts(canvas, geometry) : null;
  if (geometry.templesEstimated) {
    const frameColor = estimateFrameColor(canvas, geometry, options.frameColor);
    const armMaterial = new THREE.MeshPhysicalMaterial({
      color: frameColor, roughness: .28, metalness: .08, clearcoat: .55,
      clearcoatRoughness: .14,
    });
    const scalePx = 8.8 / canvas.width;
    const halfWidth = width / 2;
    const hingeX = Math.min(halfWidth - .08, Math.max(width * .39, geometry.lensSpan * scalePx * .98));
    for (const side of [-1, 1]) {
      const contact = contacts?.[side < 0 ? 0 : 1];
      const contactX = contact ? (contact.x - centerX) * scalePx : side * hingeX;
      const contactY = contact ? (centerY - contact.y) * scalePx : 0;
      const hingeZ = -(contactX * contactX) / 36;
      const hinge = new THREE.Mesh(new THREE.SphereGeometry(.105, 12, 8), armMaterial);
      hinge.name = side < 0 ? 'hinge-left' : 'hinge-right';
      hinge.position.set(contactX, contactY, hingeZ - .06);
      group.add(hinge);
      const path = new THREE.CatmullRomCurve3([
        new THREE.Vector3(contactX, contactY, hingeZ - .06),
        new THREE.Vector3(contactX + side * .14, contactY - .035, hingeZ - .62),
        new THREE.Vector3(contactX + side * .28, contactY - .09, -2.25),
        new THREE.Vector3(contactX + side * .22, contactY - .18, -4.55),
        new THREE.Vector3(contactX - side * .08, contactY - .3, -6.9),
      ]);
      const lens=geometry.templeLenses?.[side<0?0:1];
      const templeGeometry=lens?buildImageTemple(path,lens,scalePx,side):new THREE.TubeGeometry(path,28,.075,8,false);
      const temple = new THREE.Mesh(templeGeometry, armMaterial);
      temple.name = side < 0 ? 'temple-left' : 'temple-right';
      group.add(temple);
    }
    group.userData.templeContactFraction = .82;
  }
  // Uncorrectable source tilt remains explicit; corrected inputs carry zero
  // roll, preventing source-photo angle from being applied a second time.
  group.rotation.z = geometry.roll ?? 0;
  // Keep optical spacing in the same coordinate system as the source mesh.
  // A fixed model-unit clamp makes transparent padding change the physical fit.
  const measuredEyeDistance = geometry.lensSpan * scale;
  group.userData.eyeDistance = Number.isFinite(measuredEyeDistance) && measuredEyeDistance > 0
    ? measuredEyeDistance : width * .46;
  group.name = `image-contours-${options.id ?? 'custom'}`;
  group.userData.reconstruction = {
    version: 6,
    quality: geometry.quality === 'approximate' ? 'source-front-approximate-fit' : 'source-front-normalized',
    front: shell ? 'source-texture-over-alpha-contour-beveled-shell' : 'curved-pbr-source-mesh',
    shell: shell ? 'alpha-contour-extrusion-with-estimated-depth' : 'unavailable-source-mask-unreliable',
    temples: geometry.templesEstimated ? 'procedurally-estimated-and-face-fitted' : 'retained-in-source-image',
    hiddenGeometry: 'estimated-from-one-view',
    frontTopology: contourSurface ? 'source-alpha-triangulation' : 'conservative-curved-surface',
    hingePlacement: contacts ? 'measured-source-rim' : 'estimated',
  };
  return group;
}

/** Separate optical geometry while preserving measured source appearance. */
function buildSemanticImageEyewear(options: ParametricEyewearOptions): THREE.Group {
  const { canvas, geometry } = options;
  const lenses = geometry.lenses!;
  const rimCanvas = createImageRimLayer(canvas, lenses);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const samples: number[][] = [[], [], []];
  for (const lens of lenses) for (let i = 0; i < lens.outer.length; i += 2) {
    const outer = lens.outer[i], inner = lens.inner[i];
    for (const t of [.15, .35, .55]) {
      const x = Math.round(outer.x * (1 - t) + inner.x * t), y = Math.round(outer.y * (1 - t) + inner.y * t);
      if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) continue;
      const p = (y * canvas.width + x) * 4;
      if (pixels[p + 3] < 200) continue;
      for (let k = 0; k < 3; k++) samples[k].push(pixels[p + k]);
      break;
    }
  }
  const measuredColor = samples[0].length > 20 ? '#' + samples.map(channel => {
    channel.sort((a,b) => a-b); return channel[Math.floor(channel.length / 2)].toString(16).padStart(2, '0');
  }).join('') : options.frameColor;
  const group = buildParametricEyewear3D({ ...options, canvas: rimCanvas, frameColor: options.frameColor ?? measuredColor,
    geometry: { ...geometry, lenses: undefined, templeLenses:lenses, templesEstimated: true } });
  const scale = 8.8 / canvas.width;
  const oldVolume=group.getObjectByName('custom-frame-volume') as THREE.Mesh|undefined;
  if(oldVolume){group.remove(oldVolume);oldVolume.geometry.dispose();
    (Array.isArray(oldVolume.material)?oldVolume.material:[oldVolume.material]).forEach(m=>m.dispose());}
  for (let side = 0; side < 2; side++) {
    const lens = lenses[side], segments = lens.inner.length, rings = 8;
    // Corresponding measured inner/outer contour points form a closed ring.
    // Connecting adjacent samples keeps every quad short enough to follow the
    // front wrap. Bending a general polygon extrusion left long cap triangles
    // across the curved rim and produced triangular, sparkling highlights.
    const rimGeometry=new THREE.BufferGeometry();
    const rimPositions:number[]=[],rimUvs:number[]=[],rimIndices:number[]=[];
    const sections=[{t:.18,z:-.05},{t:.82,z:-.05},{t:1,z:-.062},{t:1,z:-.138},
      {t:.82,z:-.15},{t:.18,z:-.15},{t:0,z:-.138},{t:0,z:-.062}];
    for(const section of sections)for(let i=0;i<segments;i++) {
      const a=lens.inner[i],b=lens.outer[i];
      const sx=THREE.MathUtils.lerp(a.x,b.x,section.t),sy=THREE.MathUtils.lerp(a.y,b.y,section.t);
      const x=(sx-geometry.bridge.x)*scale,y=(geometry.opticalPupilY-sy)*scale;
      rimPositions.push(x,y,section.z-(x*x)/36);
      // Sidewall pixels come from inside the measured rim. Sampling exactly
      // on its alpha boundary imports the cutout background into the bevel.
      const uvT=THREE.MathUtils.clamp(section.t,.18,.82);
      rimUvs.push(THREE.MathUtils.lerp(a.x,b.x,uvT)/canvas.width,
        1-THREE.MathUtils.lerp(a.y,b.y,uvT)/canvas.height);
    }
    for(let section=0;section<sections.length;section++)for(let i=0;i<segments;i++) {
      const a=section*segments+i,b=section*segments+(i+1)%segments;
      const c=((section+1)%sections.length)*segments+i,d=((section+1)%sections.length)*segments+(i+1)%segments;
      rimIndices.push(a,b,c,b,d,c);
    }
    rimGeometry.setAttribute('position',new THREE.Float32BufferAttribute(rimPositions,3));
    rimGeometry.setAttribute('uv',new THREE.Float32BufferAttribute(rimUvs,2));
    rimGeometry.setIndex(rimIndices);rimGeometry.computeVertexNormals();
    // The rim volume also keeps the authored pattern, rather than exposing a solid
    // median-color rim as soon as the wearer turns their head.
    const rimTexture=new THREE.CanvasTexture(canvas);
    rimTexture.colorSpace=THREE.SRGBColorSpace;rimTexture.anisotropy=4;
    // Cutout RGB outside the product still contains the photographed white
    // background. Bevel UVs cross that boundary by a fraction of a texel;
    // respecting its alpha prevents a bright dotted outline around dark rims.
    const rimMaterial=new THREE.MeshPhysicalMaterial({color:0xffffff,map:rimTexture,toneMapped:false,
      alphaTest:.5,roughness:.30,metalness:.08,clearcoat:.35,clearcoatRoughness:.18});
    rimMaterial.userData.ownedTexture=rimTexture;
    const rim=new THREE.Mesh(rimGeometry,rimMaterial);rim.name=side===0?'image-rim-left':'image-rim-right';
    rim.renderOrder=1;rim.frustumCulled=false;group.add(rim);
    const positions: number[] = [], indices: number[] = [], uvs: number[] = [];
    const point = (x: number, y: number, crown: number) => {
      uvs.push(x / canvas.width, 1 - y / canvas.height);
      const px = (x - geometry.bridge.x) * scale;
      positions.push(px, (geometry.opticalPupilY - y) * scale, -(px * px) / 36 + crown - .018);
    };
    point(lens.center.x, lens.center.y, .04);
    for (let ring = 1; ring <= rings; ring++) {
      const t = ring / rings;
      for (const edge of lens.inner) point(lens.center.x + (edge.x - lens.center.x) * t,
        lens.center.y + (edge.y - lens.center.y) * t, .04 * (1 - t * t));
    }
    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % segments;
      indices.push(0, 1 + next, 1 + i);
      for (let ring = 1; ring < rings; ring++) {
        const a = 1 + (ring - 1) * segments + i, b = 1 + (ring - 1) * segments + next;
        const c = a + segments, d = b + segments;
        indices.push(a, b, c, b, d, c);
      }
    }
    const surface = new THREE.BufferGeometry();
    surface.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    surface.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    surface.setIndex(indices); surface.computeVertexNormals();
    // Preserve coatings, gradients, logos and any rim pixels inside an uncertain
    // optical boundary. A median color loses the selected product's identity.
    const lensTexture = new THREE.CanvasTexture(canvas);
    lensTexture.colorSpace = THREE.SRGBColorSpace;
    lensTexture.anisotropy = 4;
    // Opaque catalogue photos contain no optical alpha. Use the measured lens
    // opacity in that case; transparent assets already encode transmission in
    // their source texture and must not receive the attenuation a second time.
    const opticalAlpha:number[]=[];
    for(const dy of [-.15,0,.15])for(const dx of [-.15,0,.15]) {
      const x=Math.round(lens.center.x+dx*geometry.lensSpan);
      const y=Math.round(lens.center.y+dy*geometry.lensSpan);
      if(x>=0&&y>=0&&x<canvas.width&&y<canvas.height)opticalAlpha.push(pixels[(y*canvas.width+x)*4+3]/255);
    }
    opticalAlpha.sort((a,b)=>a-b);
    const sourceAlpha=opticalAlpha[Math.floor(opticalAlpha.length/2)]??1;
    const opacity=sourceAlpha<.94?1:THREE.MathUtils.clamp(lens.opacity,.15,1);
    const material = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, map: lensTexture, toneMapped: false,
      transparent: true, opacity, depthWrite: false,
      roughness: .12, metalness: .02, clearcoat: .32, clearcoatRoughness: .16,
      envMapIntensity: .4, side: THREE.DoubleSide,
    });
    material.userData.ownedTexture = lensTexture;
    const mesh = new THREE.Mesh(surface, material);
    mesh.name = side === 0 ? 'image-lens-left' : 'image-lens-right';
    mesh.userData.eyewearLens = true; mesh.renderOrder = 2; mesh.frustumCulled = false;
    group.add(mesh);
  }
  group.userData.preserveImageProportions = true;
  group.userData.bridgeExpansion = 0;
  group.userData.reconstruction = { ...group.userData.reconstruction,
    version: 10, front: 'source-rims-with-independent-optical-surfaces',
    lenses: 'source-textured-measured-opacity-curved-pbr', rims: 'contour-matched-indexed-beveled-rings', perspective: geometry.perspective ?? 'unchanged',
    projectedRearArms: 'evidence-gated-optical-restoration',
    opticalRestoredPixels:lenses.map(l=>l.restoredPixels??0),
    opticalSegmentation:geometry.neuralRefinement??null,
    temples:'measured-rim-section-with-estimated-length-and-ear-hook',
  };
  return group;
}

/** Triangulate only the main product outline, retaining its original UVs and holes. */
function buildTexturedContourSurface(canvas: HTMLCanvasElement, geometry: EyewearGeometryInput): THREE.BufferGeometry | null {
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const alpha = new Uint8Array(canvas.width * canvas.height);
    let coverage = 0;
    for (let p = 0; p < alpha.length; p++) {
      alpha[p] = rgba[p * 4 + 3];
      if (alpha[p] >= 80) coverage++;
    }
    if (coverage / alpha.length > .9 || coverage / alpha.length < .015) return null;
    const contour = traceAlphaSilhouette(alpha, canvas.width, canvas.height, 768);
    if (!contour || contour.outline.length < 8) return null;
    const area = (points: Array<{x:number;y:number}>) => Math.abs(points.reduce((sum,p,i) => {
      const next=points[(i+1)%points.length];return sum+p.x*next.y-next.x*p.y;
    },0)/2);
    // An auxiliary bridge bar can span both eyes while being disconnected from
    // thin rim pixels. Never discard most of the authored source in that case.
    if(area(contour.outline)-contour.holes.reduce((sum,hole)=>sum+area(hole),0)<coverage*.65)return null;
    const minX = Math.min(...contour.outline.map(p => p.x));
    const maxX = Math.max(...contour.outline.map(p => p.x));
    // A broken/transparent bridge may leave two disconnected lens components.
    // Never replace the full source with a contour covering only one lens.
    if (minX > geometry.bridge.x - geometry.lensSpan * .35 ||
        maxX < geometry.bridge.x + geometry.lensSpan * .35) return null;
    const scale = 8.8 / canvas.width;
    const point = (p: { x: number; y: number }) => new THREE.Vector2(
      (p.x - geometry.bridge.x) * scale, (geometry.opticalPupilY - p.y) * scale,
    );
    const shape = new THREE.Shape(contour.outline.map(point));
    for (const hole of contour.holes) shape.holes.push(new THREE.Path(hole.map(point)));
    const base = new THREE.ShapeGeometry(shape).toNonIndexed();
    const sourcePositions = base.getAttribute('position');
    const vertices: number[] = [], uv: number[] = [];
    const push = (p: THREE.Vector3) => {
      vertices.push(p.x, p.y, 0);
      uv.push((p.x / scale + geometry.bridge.x) / canvas.width,
        1 - (geometry.opticalPupilY - p.y / scale) / canvas.height);
    };
    // Bound edge length so the outline mesh can follow front-wrap curvature
    // without broad flat triangles or changing the traced silhouette.
    const subdivide = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, depth: number) => {
      if (depth >= 5 || Math.max(a.distanceToSquared(b), b.distanceToSquared(c), c.distanceToSquared(a)) < .25) {
        push(a); push(b); push(c); return;
      }
      const ab = a.clone().add(b).multiplyScalar(.5);
      const bc = b.clone().add(c).multiplyScalar(.5);
      const ca = c.clone().add(a).multiplyScalar(.5);
      subdivide(a, ab, ca, depth + 1); subdivide(ab, b, bc, depth + 1);
      subdivide(ca, bc, c, depth + 1); subdivide(ab, bc, ca, depth + 1);
    };
    for (let i = 0; i < sourcePositions.count; i += 3) {
      subdivide(new THREE.Vector3().fromBufferAttribute(sourcePositions, i),
        new THREE.Vector3().fromBufferAttribute(sourcePositions, i + 1),
        new THREE.Vector3().fromBufferAttribute(sourcePositions, i + 2), 0);
    }
    base.dispose();
    const mesh = new THREE.BufferGeometry();
    mesh.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    mesh.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return mesh;
  } catch { return null; }
}

/** Find the outer rim in the optical band instead of using padded image edges. */
function measureHingeContacts(canvas: HTMLCanvasElement, geometry: EyewearGeometryInput): Array<{ x: number; y: number }> | null {
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const contacts: Array<{ x: number; y: number }> = [];
    const y0 = Math.max(0, Math.floor(geometry.opticalPupilY - geometry.lensSpan * .28));
    const y1 = Math.min(canvas.height - 1, Math.ceil(geometry.opticalPupilY + geometry.lensSpan * .16));
    for (const side of [-1, 1]) {
      let contact: { x: number; y: number } | null = null;
      for (let x = side < 0 ? 0 : canvas.width - 1; side < 0 ? x < geometry.bridge.x : x > geometry.bridge.x; x -= side) {
        let count = 0, sum = 0;
        for (let y = y0; y <= y1; y++) if (rgba[(y * canvas.width + x) * 4 + 3] >= 100) { count++; sum += y; }
        if (count >= Math.max(2, geometry.lensSpan * .025)) { contact = { x, y: sum / count }; break; }
      }
      if (!contact) return null;
      contacts.push(contact);
    }
    return contacts;
  } catch { return null; }
}

/** Build a thin, beveled front rim from the isolated pixel silhouette. */
function buildSilhouetteShell(
  canvas: HTMLCanvasElement,
  geometry: EyewearGeometryInput,
  override?: string,
): THREE.Mesh | null {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const alpha = new Uint8Array(canvas.width * canvas.height);
    let opaque = 0;
    for (let p = 0; p < alpha.length; p++) {
      alpha[p] = rgba[p * 4 + 3];
      if (alpha[p] >= 80) opaque++;
    }
    // Reject failed background removal and tiny artefacts instead of turning
    // a whole product-photo rectangle into a solid 3D slab.
    const coverage = opaque / alpha.length;
    if (coverage < .015 || coverage > .82) return null;
    const contour = traceAlphaSilhouette(alpha, canvas.width, canvas.height, 512);
    if (!contour || contour.outline.length < 8) return null;
    const scale = 8.8 / canvas.width;
    const point = (p: { x: number; y: number }) => new THREE.Vector2(
      (p.x - geometry.bridge.x) * scale,
      (geometry.opticalPupilY - p.y) * scale,
    );
    const shape = new THREE.Shape();
    const outer = contour.outline.map(point);
    shape.moveTo(outer[0].x, outer[0].y);
    for (let i = 1; i < outer.length; i++) shape.lineTo(outer[i].x, outer[i].y);
    shape.closePath();
    for (const holePoints of contour.holes) {
      if (holePoints.length < 4) continue;
      const hole = new THREE.Path();
      const first = point(holePoints[0]);
      hole.moveTo(first.x, first.y);
      for (let i = 1; i < holePoints.length; i++) {
        const p = point(holePoints[i]); hole.lineTo(p.x, p.y);
      }
      hole.closePath();
      shape.holes.push(hole);
    }
    const depth = .14;
    const bevel = .025;
    const meshGeometry = new THREE.ExtrudeGeometry(shape, {
      depth, steps: 1, curveSegments: 1,
      bevelEnabled: true, bevelSegments: 2,
      bevelSize: bevel, bevelThickness: bevel,
    });
    const positions = meshGeometry.getAttribute('position');
    const width = canvas.width * scale;
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i);
      const crown = -(x * x) / 36;
      // Keep the exact source texture in front everywhere. The shell should
      // supply bevel highlights at oblique angles without repainting tortoise,
      // metallic, logo, or lens pixels in the frontal product design.
      positions.setZ(i, positions.getZ(i) - depth + crown - bevel - .025);
    }
    meshGeometry.computeVertexNormals();
    const shellMaterial = new THREE.MeshPhysicalMaterial({
      color: override ?? estimateFrameColor(canvas, geometry),
      roughness: .3, metalness: .08, clearcoat: .55, clearcoatRoughness: .16,
      side: THREE.DoubleSide,
    });
    const shell = new THREE.Mesh(meshGeometry, shellMaterial);
    shell.name = 'custom-frame-volume';
    shell.renderOrder = 2;
    shell.frustumCulled = false;
    shell.userData.width = width;
    shell.userData.holeCount = shape.holes.length;
    return shell;
  } catch {
    // Tainted or incomplete alpha is not fatal: keep the exact textured front.
    return null;
  }
}

function estimateFrameColor(canvas: HTMLCanvasElement, geometry: EyewearGeometryInput, override?: string): THREE.Color {
  if (override) return new THREE.Color(override);
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return new THREE.Color(0x242424);
    const cx = Math.round(geometry.bridge.x);
    const y = Math.max(0, Math.min(canvas.height - 1, Math.round(geometry.opticalPupilY)));
    const dx = Math.max(1, Math.round(Math.min(geometry.lensSpan * .92, canvas.width * .46)));
    const samples: number[] = [];
    for (const side of [-1, 1]) {
      const x = Math.max(0, Math.min(canvas.width - 1, cx + side * dx));
      const data = context.getImageData(Math.max(0, x - 2), Math.max(0, y - 2),
        Math.min(5, canvas.width - Math.max(0, x - 2)), Math.min(5, canvas.height - Math.max(0, y - 2))).data;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 100) samples.push((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      }
    }
    if (!samples.length) return new THREE.Color(0x242424);
    samples.sort((a, b) => a - b);
    return new THREE.Color(samples[Math.floor(samples.length / 2)]);
  } catch {
    // A tainted/mocked preview canvas must not prevent the 3D model loading.
    return new THREE.Color(0x242424);
  }
}

