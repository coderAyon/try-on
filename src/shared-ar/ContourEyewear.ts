import * as THREE from 'three';
export type Point = { x: number; y: number };
export interface ContourSpec {
  contours: [Point[], Point[]]; frameColor: string; lensColor: string;
  rimWidth?: number; depth?: number; armLength?: number;
}
/** Solid rims with holes, separate lenses, bridge, hinges and curved temples. */
export function buildContourEyewear(spec: ContourSpec) {
  const group = new THREE.Group(), rim = spec.rimWidth ?? .16, depth = spec.depth ?? .22;
  const material = new THREE.MeshPhysicalMaterial({ color: spec.frameColor, roughness: .3, metalness: .05, clearcoat: .6 });
  const glass = new THREE.MeshPhysicalMaterial({ color: spec.lensColor, roughness: .18, transparent: true, opacity: .7, transmission: 0, depthWrite: false, side: THREE.DoubleSide });
  const wrap = (x: number) => -x*x/45;
  const outlines: THREE.Vector2[][] = [];
  const add = (geometry: THREE.BufferGeometry, name: string, mat: THREE.Material = material) => {
    const mesh = new THREE.Mesh(geometry, mat); mesh.name = name; group.add(mesh); return mesh;
  };
  for (const [side, contour] of spec.contours.entries()) {
    if (contour.length < 12 || contour.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw new Error('Invalid lens contour');
    const outer = contour.map(p => new THREE.Vector2(p.x,p.y));
    if (Math.abs(THREE.ShapeUtils.area(outer)) < .3) throw new Error('Lens outline is too small');
    const center = outer.reduce((sum,p) => sum.add(p), new THREE.Vector2()).multiplyScalar(1/outer.length);
    const inner = outer.map(p => { const d = p.clone().sub(center); return center.clone().add(d.multiplyScalar(Math.max(.65, 1-rim/d.length()))); });
    outlines.push(outer);
    const shape = new THREE.Shape(outer); shape.holes.push(new THREE.Path(inner.slice().reverse()));
    const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled:true, bevelSize:.025, bevelThickness:.025, bevelSegments:2, steps:1, curveSegments:1 });
    const p = geometry.getAttribute('position');
    for (let i=0;i<p.count;i++) p.setZ(i,p.getZ(i)-depth/2+wrap(p.getX(i)));
    geometry.computeVertexNormals(); add(geometry, side ? 'rim-right' : 'rim-left');
    const lensGeometry = new THREE.ShapeGeometry(new THREE.Shape(inner)), lp = lensGeometry.getAttribute('position');
    for (let i=0;i<lp.count;i++) lp.setZ(i,wrap(lp.getX(i))-.02);
    lensGeometry.computeVertexNormals();
    const lens = add(lensGeometry, side ? 'lens-right' : 'lens-left', glass);
    lens.userData.eyewearLens = true; lens.renderOrder = 3;
  }
  const l = outlines[0].reduce((a,b) => b.x>a.x ? b:a), r = outlines[1].reduce((a,b) => b.x<a.x ? b:a);
  if (l.x>=r.x) throw new Error('Lens contours overlap; adjust the bridge');
  const bridge = new THREE.CatmullRomCurve3([new THREE.Vector3(l.x-.06,l.y,wrap(l.x)), new THREE.Vector3(0,Math.max(l.y,r.y)+.12,.03), new THREE.Vector3(r.x+.06,r.y,wrap(r.x))]);
  add(new THREE.TubeGeometry(bridge,16,rim*.6,8,false),'bridge');
  for (const [i,outline] of outlines.entries()) {
    const side = i ? 1:-1, e = outline.reduce((a,b) => side*b.x>side*a.x ? b:a), z=wrap(e.x), length=spec.armLength??6.4;
    const hinge=add(new THREE.CylinderGeometry(.09,.09,.28,8),i?'hinge-right':'hinge-left'); hinge.position.set(e.x,e.y,z);
    const path=new THREE.CatmullRomCurve3([new THREE.Vector3(e.x,e.y,z),new THREE.Vector3(e.x+side*.12,e.y,z-length*.4),new THREE.Vector3(e.x,e.y-.08,z-length*.8),new THREE.Vector3(e.x-side*.3,e.y-.7,z-length)]);
    add(new THREE.TubeGeometry(path,24,.09,8,false),i?'temple-right':'temple-left');
  }
  group.userData={bridgeExpansion:0,templeContactFraction:.8,estimatedGeometry:['rim thickness','temples','backside','physical dimensions']};
  return group;
}

/** Radial boundary tracing of an isolated front silhouette. Reject missing evidence. */
export function analyzeCutout(canvas: HTMLCanvasElement, geom: { bridge: Point; opticalPupilY:number; lensSpan:number }): ContourSpec {
  const w=canvas.width,h=canvas.height;
  if(w<64||h<16||!Number.isFinite(geom.lensSpan)||geom.lensSpan<=0) throw new Error('Choose a higher-resolution frontal product image');
  const data=canvas.getContext('2d',{willReadFrequently:true})!.getImageData(0,0,w,h).data;
  const contours: Point[][]=[],colours:number[][]=[],tints:number[][]=[],scale=8.8/w;
  for(const side of [-1,1]) {
    const cx=geom.bridge.x+side*geom.lensSpan/2,cy=geom.opticalPupilY,contour:Point[]=[];
    for(let dy=-3;dy<=3;dy++) for(let dx=-3;dx<=3;dx++) {
      const x=Math.round(cx)+dx,y=Math.round(cy)+dy;
      if(x>=0&&x<w&&y>=0&&y<h) {
        const p=(y*w+x)*4;
        if(data[p+3]>100) tints.push([data[p],data[p+1],data[p+2]]);
      }
    }
    for(let k=0;k<64;k++) {
      const angle=k*Math.PI*2/64,dx=Math.cos(angle),dy=Math.sin(angle);
      let last=0,seen=false,gap=0;
      for(let radius=1;radius<Math.max(w,h);radius++) {
        const x=Math.round(cx+dx*radius),y=Math.round(cy+dy*radius);
        if(x<0||x>=w||y<0||y>=h||(side<0?x>=geom.bridge.x-2:x<=geom.bridge.x+2)) break;
        if(data[(y*w+x)*4+3]>100) { last=radius;seen=true;gap=0; }
        else if(seen&&++gap>2) break;
      }
      if(last<4) throw new Error('Lens boundary is unclear. Choose an isolated frontal image or correct the outline.');
      const x=cx+dx*last,y=cy+dy*last;
      contour.push({x:(x-geom.bridge.x)*scale,y:(geom.opticalPupilY-y)*scale});
      const p=(Math.max(0,Math.min(h-1,Math.round(y)))*w+Math.max(0,Math.min(w-1,Math.round(x))))*4;
      if(data[p+3]>100) colours.push([data[p],data[p+1],data[p+2]]);
    }
    contours.push(contour.map((p,i)=>{
      const a=contour[(i+63)%64],b=contour[(i+1)%64];
      return {x:(a.x+p.x*2+b.x)/4,y:(a.y+p.y*2+b.y)/4};
    }));
  }
  colours.sort((a,b)=>a[0]+a[1]+a[2]-b[0]-b[1]-b[2]);
  const rgb=colours[Math.floor(colours.length*.3)]??[30,30,30];
  const hex=(v:number[])=>'#'+v.map(n=>n.toString(16).padStart(2,'0')).join('');
  tints.sort((a,b)=>a[0]+a[1]+a[2]-b[0]-b[1]-b[2]);
  return {contours:contours as [Point[],Point[]],frameColor:hex(rgb),lensColor:hex(tints[Math.floor(tints.length/2)]??[68,80,71])};
}
