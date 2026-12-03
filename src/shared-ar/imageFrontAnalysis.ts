import { restoreOpticalAppearance } from './opticalAppearance';

export interface ImagePoint { x: number; y: number }
export interface ImageLensRegion {
  center: ImagePoint;
  outer: ImagePoint[];
  inner: ImagePoint[];
  color: [number, number, number];
  opacity: number;
  /** Number of optical pixels reconstructed from confident temple evidence. */
  restoredPixels?: number;
}
export interface AnalyzedImageFront {
  canvas: HTMLCanvasElement;
  lenses: ImageLensRegion[];
  perspective: 'unchanged' | 'estimated-projective' | 'estimated-pair-rectification';
  bridge: ImagePoint;
  opticalPupilY: number;
  lensSpan: number;
}

const median = (values: number[]) => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const bounds = (points: ImagePoint[]) => ({
  left: Math.min(...points.map(p=>p.x)), right: Math.max(...points.map(p=>p.x)),
  top: Math.min(...points.map(p=>p.y)), bottom: Math.max(...points.map(p=>p.y)),
});
const path = (ctx: CanvasRenderingContext2D, points: ImagePoint[]) => {
  ctx.moveTo(points[0].x,points[0].y);
  points.slice(1).forEach(p=>ctx.lineTo(p.x,p.y));ctx.closePath();
};

/** Measure a product's optical front from pixels, excluding narrow projected arms.
 * Bounded radial tracing is independent of frame family. No stock contours are used.
 * Ambiguous, clipped or mostly empty regions fail closed to the existing source path.
 */
export function analyzeImageFront(canvas: HTMLCanvasElement, eyes: ImagePoint[], span: number): AnalyzedImageFront | null {
  if(eyes.length!==2 || span<30) return null;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return null;
  const w=canvas.width,h=canvas.height;
  const rgba=ctx.getImageData(0,0,w,h).data;
  const pixel=(x:number,y:number)=> (Math.round(y)*w+Math.round(x))*4;
  const visible=(x:number,y:number)=>x>=0&&x<w-1&&y>=0&&y<h-1&&rgba[pixel(x,y)+3]>24;
  const lenses:ImageLensRegion[]=[];
  const sampleCount=128;
  for(let side=0;side<2;side++) {
    const center={...eyes[side]};
    const interiorAlpha=rgba[pixel(center.x,center.y)+3];
    const contourAlpha=Math.max(24,Math.min(80,interiorAlpha*.4));
    const opticalVisible=(x:number,y:number)=>x>=0&&x<w-1&&y>=0&&y<h-1&&rgba[pixel(x,y)+3]>contourAlpha;
    // A filled optical interior is required. Clear/empty cutouts retain fallback.
    let filled=0,total=0;
    for(let y=-.15*span;y<=.15*span;y+=Math.max(1,span/80))for(let x=-.2*span;x<=.2*span;x+=Math.max(1,span/80)){
      total++;if(visible(center.x+x,center.y+y))filled++;
    }
    if(filled/total<.72)return null;
    const radii:number[]=[];let clipped=0;
    for(let a=0;a<sampleCount;a++) {
      const angle=a*Math.PI*2/sampleCount,c=Math.cos(angle),s=Math.sin(angle);
      const towardBridge=side===0?c>0:c<0;
      const maxRadius=Math.min(span*.73,towardBridge?span*.47/Math.max(.1,Math.abs(c)):Infinity);
      let radius=maxRadius,gap=0;
      for(let r=span*.12;r<maxRadius;r+=1) {
        if(!opticalVisible(center.x+c*r,center.y+s*r))gap++;else gap=0;
        if(gap>=Math.max(2,span*.012)){radius=r-gap+1;break;}
      }
      if(radius===maxRadius)clipped++;
      radii.push(radius);
    }
    if(clipped>sampleCount*.27)return null;
    // Thin temple protrusions affect a narrow angle interval. Reject those
    // excursions while retaining broad corners, cat-eye tips and asymmetric rims.
    const stable=radii.map((r,i)=>{
      const local=median(Array.from({length:13},(_,j)=>radii[(i+j-6+sampleCount)%sampleCount]));
      return r>local+span*.055?local:r;
    });
    const smooth=stable.map((r,i)=>(stable[(i+sampleCount-1)%sampleCount]+r*2+stable[(i+1)%sampleCount])/4);
    const outer=smooth.map((r,a)=>({x:center.x+Math.cos(a*Math.PI*2/sampleCount)*r,y:center.y+Math.sin(a*Math.PI*2/sampleCount)*r}));
    const box=bounds(outer),width=box.right-box.left,height=box.bottom-box.top;
    if(width<span*.45||width>span*1.2||height<span*.24||height>span*1.05)return null;
    // Locate the lens/rim color boundary close to the measured exterior.
    // Missing edge evidence gets a narrow, explicit estimated construction rim.
    const centerAlpha=rgba[pixel(center.x,center.y)+3];
    const innerRadii=smooth.map((radius,a)=>{
      const angle=a*Math.PI*2/sampleCount,c=Math.cos(angle),s=Math.sin(angle);
      let edge=radius-Math.max(2,span*.025),best=22;
      for(let r=radius*.70;r<radius-Math.max(2,span*.012);r++){
        const x0=center.x+c*(r-1),y0=center.y+s*(r-1),x1=center.x+c*(r+1),y1=center.y+s*(r+1);
        if(!visible(x0,y0)||!visible(x1,y1))continue;
        const p=pixel(x0,y0),q=pixel(x1,y1);
        // Original translucent lens alpha provides stronger boundary evidence
        // than reflections or printed arms within that lens.
        if(centerAlpha<220 && rgba[q+3]>Math.min(245,centerAlpha+70) && rgba[p+3]<rgba[q+3]-25){edge=r;break;}
        const gradient=centerAlpha<220?0:Math.hypot(rgba[p]-rgba[q],rgba[p+1]-rgba[q+1],rgba[p+2]-rgba[q+2]);
        if(gradient>best){best=gradient;edge=r;}
      }
      edge=Math.max(radius*.76,Math.min(radius-Math.max(1,span*.012),edge));
      return edge;
    });
    // Regularize rim thickness around the closed optical boundary. Independent
    // per-ray gradient maxima create sawtooth holes and triangular highlights.
    const thickness=innerRadii.map((r,i)=>smooth[i]-r);
    const typicalThickness=median(thickness);
    const localThickness=thickness.map((_,i)=>Math.min(typicalThickness*1.6,
      median(Array.from({length:9},(_,j)=>thickness[(i+j-4+sampleCount)%sampleCount]))));
    const inner=localThickness.map((t,a)=>{
      const width=(localThickness[(a+sampleCount-1)%sampleCount]+t*2+localThickness[(a+1)%sampleCount])/4;
      const radius=smooth[a]-width,angle=a*Math.PI*2/sampleCount;
      return {x:center.x+Math.cos(angle)*radius,y:center.y+Math.sin(angle)*radius};
    });
    const channels:number[][]=[[],[],[],[]];
    for(let y=-height*.22;y<=height*.22;y+=2)for(let x=-width*.22;x<=width*.22;x+=2){
      const sx=center.x+x,sy=center.y+y;if(!visible(sx,sy))continue;
      const i=pixel(sx,sy);for(let k=0;k<4;k++)channels[k].push(rgba[i+k]);
    }
    if(channels[0].length<16)return null;
    const color=channels.slice(0,3).map(median) as [number,number,number];
    const alpha=median(channels[3])/255;
    const luminance=(color[0]+color[1]+color[2])/3;
    lenses.push({center,outer,inner,color,opacity:alpha<.94?Math.max(.15,alpha):Math.max(.48,Math.min(.94,1-luminance/400))});
  }
  const left=bounds(lenses[0].outer),right=bounds(lenses[1].outer);
  const heightRatio=(right.bottom-right.top)/(left.bottom-left.top);
  const widthRatio=(right.right-right.left)/(left.right-left.left);
  const cx=(eyes[0].x+eyes[1].x)/2,cy=(eyes[0].y+eyes[1].y)/2;
  // Preserve supported auxiliary bridge bars (e.g. double-bridge aviators).
  // A long, nearly horizontal alpha run distinguishes a bar from an isolated
  // rear-arm stroke. Its source pixels remain authored geometry and texture.
  const bridgeBands:Array<{top:number;bottom:number}>=[];
  const bridgeTop=Math.max(0,Math.floor(Math.min(left.top,right.top)-span*.07));
  let bandStart=-1;
  for(let y=bridgeTop;y<=Math.min(h-1,Math.ceil(cy));y++){
    let support=0,count=0;
    for(let x=Math.floor(cx-span*.16);x<=cx+span*.16;x++){count++;if(visible(x,y))support++;}
    if(support/Math.max(1,count)>.75){if(bandStart<0)bandStart=y;}
    else if(bandStart>=0){if(y-bandStart<span*.035)bridgeBands.push({top:bandStart-1,bottom:y+1});bandStart=-1;}
  }
  if(bandStart>=0&&cy-bandStart<span*.035)bridgeBands.push({top:bandStart-1,bottom:Math.min(h-1,Math.ceil(cy))+1});
  // Perspective scale varies consistently in both dimensions. A style-dependent
  // aspect difference alone never justifies frontalizing the original product.
  let projective=0;
  if(Math.abs(Math.log(heightRatio/widthRatio))<.17&&Math.abs(Math.log(heightRatio))>.12&&heightRatio>.60&&heightRatio<1.67){
    projective=2*(heightRatio-1)/(span*(heightRatio+1));
    if(Math.abs(projective)*span>.48)projective=0;
  }
  const transform=(p:ImagePoint):ImagePoint=>{
    const x=p.x-cx,y=p.y-cy,d=1+projective*x;
    return {x:cx+x/d,y:cy+y/d};
  };
  const transformed=lenses.map(l=>({...l,center:transform(l.center),outer:l.outer.map(transform),inner:l.inner.map(transform)}));
  // Do not force bilateral symmetry: a single oblique photograph does not
  // identify the unseen frontal contour. Averaging the two outlines changes
  // corners and rim thickness even when all source pixels are transported.
  const barPoints=bridgeBands.flatMap(b=>[{x:cx-span*.28,y:b.top},{x:cx+span*.28,y:b.bottom}]).map(transform);
  const box=bounds([...transformed.flatMap(l=>l.outer),...barPoints]);
  const pad=Math.max(3,span*.025),x0=Math.floor(box.left-pad),y0=Math.floor(box.top-pad);
  const out=document.createElement('canvas');out.width=Math.ceil(box.right+pad-x0);out.height=Math.ceil(box.bottom+pad-y0);
  if(out.width>1600||out.height>1200)return null;
  const output=out.getContext('2d')!,image=output.createImageData(out.width,out.height);
  // Inverse warp with premultiplied-alpha bilinear sampling avoids edge fringes.
  for(let y=0;y<out.height;y++)for(let x=0;x<out.width;x++){
    let tx=x+x0,ty=y+y0;
    const u=tx-cx,v=ty-cy,d=1-projective*u,sx=cx+u/d,sy=cy+v/d;
    const ix=Math.floor(sx),iy=Math.floor(sy);if(ix<0||iy<0||ix>=w-1||iy>=h-1)continue;
    const fx=sx-ix,fy=sy-iy,weights=[(1-fx)*(1-fy),fx*(1-fy),(1-fx)*fy,fx*fy];
    const offsets=[(iy*w+ix)*4,(iy*w+ix+1)*4,((iy+1)*w+ix)*4,((iy+1)*w+ix+1)*4];
    const p=(y*out.width+x)*4;let alpha=0;
    for(let i=0;i<4;i++)alpha+=rgba[offsets[i]+3]*weights[i];
    image.data[p+3]=alpha;if(alpha<1)continue;
    for(let k=0;k<3;k++){let value=0;for(let i=0;i<4;i++)value+=rgba[offsets[i]+k]*rgba[offsets[i]+3]*weights[i];image.data[p+k]=value/alpha;}
  }
  output.putImageData(image,0,0);
  const shift=(p:ImagePoint)=>({x:p.x-x0,y:p.y-y0});
  const regions=transformed.map(l=>({...l,center:shift(l.center),outer:l.outer.map(shift),inner:l.inner.map(shift)}));
  // Keep only optical fronts and the measured central bridge, excluding all
  // rear-arm projections outside them before any real 3D temple is created.
  const mask=document.createElement('canvas');mask.width=out.width;mask.height=out.height;
  const m=mask.getContext('2d')!;m.fillStyle='#fff';m.beginPath();regions.forEach(l=>path(m,l.outer));m.fill();
  let bridgeY=cy-span*.18,best=Infinity;
  for(let y=Math.max(0,Math.floor(cy-span*.4));y<Math.min(h,cy+span*.12);y++){
    if(visible(cx,y)&&Math.abs(y-(cy-span*.18))<best){best=Math.abs(y-(cy-span*.18));bridgeY=y;}
  }
  const bridgeCorners=[{x:cx-span*.28,y:bridgeY-span*.055},{x:cx+span*.28,y:bridgeY-span*.055},{x:cx+span*.28,y:bridgeY+span*.055},{x:cx-span*.28,y:bridgeY+span*.055}].map(transform).map(shift);
  m.beginPath();path(m,bridgeCorners);m.fill();
  for(const band of bridgeBands){
    const corners=[{x:cx-span*.28,y:band.top},{x:cx+span*.28,y:band.top},{x:cx+span*.28,y:band.bottom},{x:cx-span*.28,y:band.bottom}].map(transform).map(shift);
    m.beginPath();path(m,corners);m.fill();
  }
  output.globalCompositeOperation='destination-in';output.drawImage(mask,0,0);output.globalCompositeOperation='source-over';
  const restored=restoreOpticalAppearance(out,regions);
  regions.forEach((lens,i)=>{lens.restoredPixels=restored[i];});
  // Distance-transform peaks are tracing seeds, not optical centers. Shallow
  // rectangular lenses have a whole plateau of equally large inscribed circles;
  // using whichever pixel wins that tie changes the fitted scale dramatically.
  // Measure anchors from the completed outlines without stretching their pixels.
  const opticalCenters=regions.map(lens=>{
    const b=bounds(lens.outer);
    return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2};
  });
  const bridge={x:(opticalCenters[0].x+opticalCenters[1].x)/2,y:(opticalCenters[0].y+opticalCenters[1].y)/2};
  return {canvas:out,lenses:regions,perspective:projective?'estimated-projective':'unchanged',bridge,opticalPupilY:bridge.y,lensSpan:Math.hypot(opticalCenters[1].x-opticalCenters[0].x,opticalCenters[1].y-opticalCenters[0].y)};
}

/** Source-faithful rim layer. Lens interiors are rendered as separate PBR meshes. */
export function createImageRimLayer(canvas: HTMLCanvasElement,lenses:ImageLensRegion[]):HTMLCanvasElement{
  const rim=document.createElement('canvas');rim.width=canvas.width;rim.height=canvas.height;
  const ctx=rim.getContext('2d')!;ctx.drawImage(canvas,0,0);
  ctx.globalCompositeOperation='destination-out';ctx.beginPath();lenses.forEach(l=>path(ctx,l.inner));ctx.fill();
  ctx.globalCompositeOperation='source-over';return rim;
}
