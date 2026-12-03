import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildContourEyewear, type Point } from '../src/shared-ar/ContourEyewear';
import { EyewearRig } from '../src/utils/landmarkEyewear';
const signatures = new Set<string>();
for (const style of ['rectangular','round','wayfarer','aviator','cat-eye']) {
  const contours = [-1,1].map(side => Array.from({length:64},(_,i) => {
    const t=i*Math.PI*2/64,c=Math.cos(t),s=Math.sin(t);
    let x=1.75*c,y=1.35*s;
    if(style==='rectangular') {x=1.75*Math.sign(c)*Math.sqrt(Math.abs(c));y=1.1*Math.sign(s)*Math.sqrt(Math.abs(s));}
    if(style==='wayfarer') {x*=1+.15*s;y*=.85;}
    if(style==='aviator') {x*=1-.15*s;y*=s<0?1.25:.8;}
    if(style==='cat-eye') {y+=Math.max(0,side*c)*.5;x*=1+.12*s;}
    return {x:x+side*2.4,y};
  })) as [Point[],Point[]];
  const model=buildContourEyewear({contours,frameColor:'#252525',lensColor:'#445047'});
  assert.equal(model.children.length,9);
  assert.equal(model.children.filter(m=>m.name.startsWith('lens-')).length,2);
  signatures.add(JSON.stringify(contours));
  model.updateMatrixWorld(true);
  for(const child of model.children) {
    const mesh=child as THREE.Mesh, p=mesh.geometry.getAttribute('position'),index=mesh.geometry.index;
    assert([...p.array].every(Number.isFinite));
    assert(!(mesh.geometry instanceof THREE.PlaneGeometry),'No image planes');
    const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();
    const count=index?.count??p.count;
    for(let i=0;i<count;i+=3) {
      a.fromBufferAttribute(p,index?index.getX(i):i);b.fromBufferAttribute(p,index?index.getX(i+1):i+1);c.fromBufferAttribute(p,index?index.getX(i+2):i+2);
      assert(b.sub(a).cross(c.sub(a)).lengthSq()>1e-16,`${style}/${mesh.name}: degenerate triangle`);
    }
  }
  for(const side of [-1,1]) {
    const ray=new THREE.Raycaster(new THREE.Vector3(side*2.4,0,10),new THREE.Vector3(0,0,-1));
    assert.equal(ray.intersectObjects(model.children.filter(o=>o.name.startsWith('rim-'))).length,0,'Lens opening must be geometric hole');
    assert(ray.intersectObjects(model.children.filter(o=>o.name.startsWith('lens-'))).length>0,'Separate lens fills opening');
  }
  const rig=new EyewearRig(model);
  assert(rig.eyeDistance>3 && rig.frontWidth>6);
  rig.dispose();
  console.log('PASS:',style,'solid rims, openings, separate lenses, nondegenerate meshes, EyewearRig compatibility');
}
assert.equal(signatures.size,5);
