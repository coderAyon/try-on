import * as THREE from 'three';
import type { ImageLensRegion } from './imageFrontAnalysis';

/** A rounded rectangular sweep keeps acetate arms broad and metal arms fine.
 * Dimensions are inferred from measured rim thickness, never the product name.
 * Unseen arm length, taper and ear hook remain explicitly estimated geometry.
 */
export function buildImageTemple(path: THREE.CatmullRomCurve3, lens: ImageLensRegion,
  scale: number, side: number): THREE.BufferGeometry {
  const distances=lens.outer.map((p,i)=>Math.hypot(p.x-lens.inner[i].x,p.y-lens.inner[i].y));
  distances.sort((a,b)=>a-b);
  const thickness=distances[Math.floor(distances.length*.6)]*scale;
  const height=THREE.MathUtils.clamp(thickness*1.2,.065,.52);
  const depth=THREE.MathUtils.clamp(height*.42,.045,.20);
  const crossSegments=12,segments=40,positions:number[]=[],indices:number[]=[],uv:number[]=[];
  for(let i=0;i<=segments;i++){
    const t=i/segments,p=path.getPointAt(t),tangent=path.getTangentAt(t).normalize();
    const horizontal=new THREE.Vector3(tangent.z,0,-tangent.x).normalize();
    const vertical=new THREE.Vector3().crossVectors(tangent,horizontal).normalize();
    const taper=t<.18?1:THREE.MathUtils.lerp(1,.48,(t-.18)/.82);
    // Superellipse gives a softly rounded acetate section without tube-like arms.
    for(let j=0;j<crossSegments;j++){
      const a=2*Math.PI*j/crossSegments,c=Math.cos(a),s=Math.sin(a);
      const hx=Math.sign(c)*Math.sqrt(Math.abs(c))*depth*.5*taper;
      const hy=Math.sign(s)*Math.sqrt(Math.abs(s))*height*.5*taper;
      const q=p.clone().addScaledVector(horizontal,hx).addScaledVector(vertical,hy);
      positions.push(q.x,q.y,q.z);uv.push(t,j/crossSegments);
      if(i<segments){const next=(j+1)%crossSegments,a0=i*crossSegments+j,b=i*crossSegments+next;
        indices.push(a0,b,a0+crossSegments,b,b+crossSegments,a0+crossSegments);}
    }
  }
  // Closed ends avoid visible hollow tubes when the frame turns.
  for(let j=1;j<crossSegments-1;j++){
    indices.push(0,j+1,j);
    const end=segments*crossSegments;indices.push(end,end+j,end+j+1);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geometry.setIndex(indices);geometry.computeVertexNormals();
  geometry.userData={estimated:true,section:'measured-rim-rounded-rectangle',height,depth,side};
  return geometry;
}
