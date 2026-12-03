import type { ImageLensRegion, ImagePoint } from './imageFrontAnalysis';
import type { EyewearGeometryInput } from './ParametricEyewearBuilder';
import { restoreOpticalAppearance } from './opticalAppearance';

export interface OpticalMaskCandidate { mask: Uint8Array; score: number }
export interface OpticalSegmentation { width: number; height: number; candidates: OpticalMaskCandidate[][]; engine?: string }
const area = (points: ImagePoint[]) => Math.abs(points.reduce((sum,p,i)=>{
  const q=points[(i+1)%points.length];return sum+p.x*q.y-q.x*p.y;
},0))/2;
const quantile=(values:number[],q:number)=>[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*q))];

/** Projective normalization preserves contour order, but not uniform polar angles. */
function contourDirections(lens:ImageLensRegion) {
  return lens.outer.map(p=>{
    const x=p.x-lens.center.x,y=p.y-lens.center.y,radius=Math.hypot(x,y);
    return {x:x/radius,y:y/radius,radius,angle:(Math.atan2(y,x)+Math.PI*2)%(Math.PI*2)};
  });
}

function opticalCenter(lens:ImageLensRegion):ImagePoint {
  const xs=lens.outer.map(p=>p.x),ys=lens.outer.map(p=>p.y);
  return {x:(Math.min(...xs)+Math.max(...xs))/2,y:(Math.min(...ys)+Math.max(...ys))/2};
}

/** Keep the prompted optical component, never a disconnected background mask. */
function component(mask:Uint8Array,w:number,h:number,center:ImagePoint) {
  if(!Number.isFinite(center.x)||!Number.isFinite(center.y)||Math.round(center.x)<0||Math.round(center.x)>=w||Math.round(center.y)<0||Math.round(center.y)>=h)return null;
  const seed=Math.round(center.y)*w+Math.round(center.x);
  if(!mask[seed])return null;
  const output=new Uint8Array(w*h),queue=new Int32Array(w*h);let read=0,end=1;queue[0]=seed;output[seed]=1;
  while(read<end){const p=queue[read++],x=p%w,y=Math.floor(p/w);
    for(const n of [x>0?p-1:-1,x<w-1?p+1:-1,y>0?p-w:-1,y<h-1?p+w:-1]){
      if(n>=0&&mask[n]&&!output[n]){output[n]=1;queue[end++]=n;}
    }
  }
  return {mask:output,area:end};
}

export function selectOpticalMask(candidates:OpticalMaskCandidate[],w:number,h:number,lens:ImageLensRegion,other:ImagePoint) {
  let best:{mask:Uint8Array;score:number}|null=null;
  const expected=area(lens.outer),directions=contourDirections(lens);
  if(directions.length<3||directions.some(p=>!Number.isFinite(p.radius)||p.radius<=0))return null;
  const ordered=[...directions].sort((a,b)=>a.angle-b.angle);
  // Intersect the actual polygon edge on a pixel's ray. Indexing a radius by
  // angle only works before perspective correction and can reject a good mask.
  const boundaryRadius=(dx:number,dy:number,radius:number)=>{
    if(radius===0)return Infinity;
    const angle=(Math.atan2(dy,dx)+Math.PI*2)%(Math.PI*2);
    let lo=0,hi=ordered.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(ordered[mid].angle<angle)lo=mid+1;else hi=mid;}
    const a=ordered[(lo+ordered.length-1)%ordered.length],b=ordered[lo%ordered.length];
    const ax=a.x*a.radius,ay=a.y*a.radius,ex=b.x*b.radius-ax,ey=b.y*b.radius-ay;
    const denominator=(dx*ey-dy*ex)/radius;
    return Math.abs(denominator)>1e-10?(ax*ey-ay*ex)/denominator:Math.max(a.radius,b.radius);
  };
  for(const candidate of candidates){
    if(candidate.mask.length!==w*h||!Number.isFinite(candidate.score)||candidate.score<.7)continue;
    const c=component(candidate.mask,w,h,lens.center);if(!c||c.area<expected*.30||c.area>expected*1.12)continue;
    if(c.mask[Math.round(other.y)*w+Math.round(other.x)])continue;
    let outside=0,inside=0;
    for(let p=0;p<c.mask.length;p++)if(c.mask[p]){
      const dx=p%w-lens.center.x,dy=Math.floor(p/w)-lens.center.y;
      const radius=Math.hypot(dx,dy);
      if(radius>boundaryRadius(dx,dy,radius)+3)outside++;else inside++;
    }
    if(outside>c.area*.06)continue;
    const score=Math.min(1,candidate.score)-outside/c.area;
    if(!best||score>best.score)best={mask:c.mask,score};
  }
  return best;
}

/** Learned optical boundaries constrain source geometry; source colour is retained. */
export function refineOpticalGeometry(canvas:HTMLCanvasElement,geometry:EyewearGeometryInput,segmentation:OpticalSegmentation) {
  const {width:w,height:h}=canvas;
  if(w!==segmentation.width||h!==segmentation.height||geometry.lenses?.length!==2)return null;
  const originals=geometry.lenses,span=geometry.lensSpan;
  const accepted=originals.map((lens,i)=>selectOpticalMask(segmentation.candidates[i]||[],w,h,lens,originals[1-i].center));
  // Both eyes must provide evidence before changing a product's silhouette.
  if(accepted.some(x=>!x))return null;
  const lenses=originals.map((lens,side)=>{
    const count=lens.outer.length,mask=accepted[side]!.mask;
    const directions=contourDirections(lens),radii=directions.map(p=>p.radius);
    const measured=radii.map((max,a)=>{
      const {x:dx,y:dy}=directions[a];let last=0,gap=0;
      for(let r=0;r<=max+2;r++){
        const x=Math.round(lens.center.x+dx*r),y=Math.round(lens.center.y+dy*r);
        if(x>=0&&x<w&&y>=0&&y<h&&mask[y*w+x]){last=r;gap=0;}
        else if(++gap>Math.max(3,span*.018)&&r>span*.12)break;
      }
      return last;
    });
    // Reject masks that selected a reflection/printed temple inside the lens.
    if(measured.filter((r,i)=>r<radii[i]*.50).length>count*.12)return null;
    const innerR=measured.map((r,i)=>{
      const neighborhood=Array.from({length:5},(_,j)=>measured[(i+j-2+count)%count]);
      return quantile(neighborhood,.5);
    });
    const smooth=(values:number[])=>values.map((r,i)=>(values[(i+count-1)%count]+2*r+values[(i+1)%count])/4);
    const toPoints=(values:number[])=>values.map((r,i)=>({x:lens.center.x+directions[i].x*r,y:lens.center.y+directions[i].y*r}));
    // The learned mask labels the optical interior, not the exterior rim.
    // Estimating an entire rim from its lower-edge thickness cut away thick
    // brows, corners and asymmetric details even with a perfect optical mask.
    // Keep the independently traced source silhouette and refine only the hole.
    return {...lens,inner:toPoints(smooth(innerR.map((r,i)=>Math.min(r,radii[i]-Math.max(1,span*.006))))),
      outer:lens.outer.map(p=>({...p}))};
  });
  if(lenses.some(x=>!x))return null;
  const regions=lenses as ImageLensRegion[];
  const out=document.createElement('canvas');out.width=w;out.height=h;
  const context=out.getContext('2d')!;context.drawImage(canvas,0,0);
  const maskCanvas=document.createElement('canvas');maskCanvas.width=w;maskCanvas.height=h;
  const maskContext=maskCanvas.getContext('2d')!;
  maskContext.fillStyle='white';
  for(const lens of regions){maskContext.beginPath();lens.outer.forEach((p,i)=>i?maskContext.lineTo(p.x,p.y):maskContext.moveTo(p.x,p.y));maskContext.closePath();maskContext.fill();}
  // Preserve the complete source bridge corridor, including double bridges.
  const left=geometry.bridge.x-span*.28;
  const right=geometry.bridge.x+span*.28;
  const bridgeTop=Math.max(0,Math.min(...regions.flatMap(l=>l.outer.map(p=>p.y)))-span*.025);
  maskContext.fillRect(left,bridgeTop,Math.max(1,right-left),h-bridgeTop);
  context.globalCompositeOperation='destination-in';context.drawImage(maskCanvas,0,0);context.globalCompositeOperation='source-over';
  const restored=restoreOpticalAppearance(out,regions);
  regions.forEach((l,i)=>l.restoredPixels=(l.restoredPixels||0)+restored[i]);
  // Keep fitting tied to the measured lens-body exterior. Segmentation noise
  // inside an optical opening must not move the bridge or rescale the product.
  // Trace seeds remain independent of these optical bounds.
  const centers=regions.map(opticalCenter);
  const bridge={x:(centers[0].x+centers[1].x)/2,y:(centers[0].y+centers[1].y)/2};
  const lensSpan=Math.hypot(centers[1].x-centers[0].x,centers[1].y-centers[0].y);
  return {canvas:out,geometry:{...geometry,lenses:regions,bridge,opticalPupilY:bridge.y,lensSpan,
    neuralRefinement:{method:segmentation.engine||'local-optical-segmentation',scores:accepted.map(x=>x!.score)}}};
}
