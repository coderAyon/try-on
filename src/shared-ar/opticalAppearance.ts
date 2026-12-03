import type { ImageLensRegion } from './imageFrontAnalysis';

/** Reconstruct only confidently identified photographed temple intrusions.
 * A robust colour field separates dark, upper/side-attached components from tint and
 * reflections. Boundary-conditioned diffusion fills the missing optical pixels.
 * All processing is local; rims and broad/boundary-to-boundary artwork survive.
 */
export function restoreOpticalAppearance(canvas: HTMLCanvasElement, lenses: ImageLensRegion[]): number[] {
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)return lenses.map(()=>0);
  const {width:w,height:h}=canvas;
  const image=ctx.getImageData(0,0,w,h), source=new Uint8ClampedArray(image.data);
  const repaired:number[]=[];
  for(const lens of lenses){
    const xs=lens.inner.map(p=>p.x),ys=lens.inner.map(p=>p.y);
    const x0=Math.max(0,Math.floor(Math.min(...xs))),x1=Math.min(w-1,Math.ceil(Math.max(...xs)));
    const y0=Math.max(0,Math.floor(Math.min(...ys))),y1=Math.min(h-1,Math.ceil(Math.max(...ys)));
    const lw=x1-x0+1,lh=y1-y0+1,n=lw*lh;
    if(lw<24||lh<20){repaired.push(0);continue;}
    const maskCanvas=document.createElement('canvas');maskCanvas.width=lw;maskCanvas.height=lh;
    const mc=maskCanvas.getContext('2d')!;mc.beginPath();
    lens.inner.forEach((p,i)=>i?mc.lineTo(p.x-x0,p.y-y0):mc.moveTo(p.x-x0,p.y-y0));mc.closePath();mc.fill();
    const md=mc.getImageData(0,0,lw,lh).data,mask=new Uint8Array(n);
    const index=(p:number)=>((Math.floor(p/lw)+y0)*w+p%lw+x0)*4;
    // Keep a margin inside the measured optical edge. Never inpaint rim pixels.
    const margin=Math.max(2,Math.round(Math.min(lw,lh)*.045));
    for(let y=margin;y<lh-margin;y++)for(let x=margin;x<lw-margin;x++){
      let safe=true;
      for(const [dx,dy] of [[0,0],[-margin,0],[margin,0],[0,-margin],[0,margin]])
        if(md[((y+dy)*lw+x+dx)*4+3]<250)safe=false;
      if(safe)mask[y*lw+x]=1;
    }
    const samples:number[]=[];
    for(let p=0;p<n;p+=3)if(mask[p]&&source[index(p)+3]>32)samples.push(p);
    if(samples.length<60){repaired.push(0);continue;}
    const median=(v:number[])=>v.sort((a,b)=>a-b)[Math.floor(v.length/2)];
    const med=Array.from({length:4},(_,k)=>median(samples.map(p=>source[index(p)+k])));
    const luma=(p:number)=>.2126*source[p]+.7152*source[p+1]+.0722*source[p+2];
    const medLight=.2126*med[0]+.7152*med[1]+.0722*med[2];
    const translucent=med[3]<215;
    // Very dark opaque lenses do not contain enough contrast evidence.
    if(!translucent&&medLight<18){repaired.push(0);continue;}
    // Iteratively reweighted planar field preserves broad tint gradients while
    // excluding arm occlusions and bright studio reflections from its estimate.
    const fields=med.map(v=>[v,0,0]);
    const coord=(p:number)=>[1,(p%lw)/lw-.5,Math.floor(p/lw)/lh-.5];
    for(let iteration=0;iteration<5;iteration++)for(let k=0;k<4;k++){
      const a=Array.from({length:3},()=>[0,0,0,0]);
      for(const p of samples){
        const c=coord(p),value=source[index(p)+k];
        const predicted=fields[k].reduce((s,v,j)=>s+v*c[j],0);
        const weight=Math.min(1,12/Math.max(1,Math.abs(value-predicted)));
        for(let i=0;i<3;i++){for(let j=0;j<3;j++)a[i][j]+=weight*c[i]*c[j];a[i][3]+=weight*c[i]*value;}
      }
      for(let col=0;col<3;col++){
        const pivot=a[col][col];if(Math.abs(pivot)<1e-6)continue;
        for(let j=col;j<4;j++)a[col][j]/=pivot;
        for(let row=0;row<3;row++)if(row!==col){const factor=a[row][col];for(let j=col;j<4;j++)a[row][j]-=factor*a[col][j];}
      }
      fields[k]=a.map(row=>row[3]);
    }
    const predict=(p:number,k:number)=>{const c=coord(p);return fields[k].reduce((s,v,j)=>s+v*c[j],0);};
    const deviations=samples.map(p=>Math.abs(luma(index(p))-(.2126*predict(p,0)+.7152*predict(p,1)+.0722*predict(p,2))));
    const contrast=Math.max(Math.max(12,Math.min(22,medLight*.28)),median(deviations)*3.5);
    const candidate=new Uint8Array(n),visited=new Uint8Array(n),repair=new Uint8Array(n);
    for(let p=0;p<n;p++)if(mask[p]){
      const i=index(p),expected=.2126*predict(p,0)+.7152*predict(p,1)+.0722*predict(p,2);
      const darker=expected-luma(i)>contrast;
      const opaqueIntrusion=translucent&&source[i+3]-predict(p,3)>45&&expected-luma(i)>10;
      if(darker||opaqueIntrusion)candidate[p]=1;
    }
    const queue=new Int32Array(n);
    for(let start=0;start<n;start++){
      if(!candidate[start]||visited[start])continue;
      let head=0,tail=1,minX=lw,maxX=0,minY=lh,maxY=0;queue[0]=start;visited[start]=1;
      while(head<tail){
        const p=queue[head++],x=p%lw,y=Math.floor(p/lw);
        minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
        for(const q of [x?p-1:-1,x<lw-1?p+1:-1,y?p-lw:-1,y<lh-1?p+lw:-1])
          if(q>=0&&!visited[q]&&candidate[q]){visited[q]=1;queue[tail++]=q;}
      }
      // Photographed stems enter near the upper/side edge and terminate inside the
      // lens. Whole-lens stripes and large printed artwork fail these gates.
      const upperEntry=minY<lh*.28;
      const sideEntry=(minX<lw*.18||maxX>lw*.82)&&minY<lh*.55;
      if(tail<Math.max(8,n*.001)||tail>n*.20||(!upperEntry&&!sideEntry)||maxY>lh*.82||
        maxY-minY<lh*.07||maxX-minX<lw*.025||maxX-minX>lw*.65)continue;
      for(let j=0;j<tail;j++){
        const p=queue[j];repair[p]=1;
        for(const q of [p-1,p+1,p-lw,p+lw])if(q>=0&&q<n&&mask[q])repair[q]=1;
      }
    }
    const holes:number[]=[];for(let p=0;p<n;p++)if(repair[p])holes.push(p);
    if(!holes.length){repaired.push(0);continue;}
    const values=new Float32Array(n*4);
    for(let p=0;p<n;p++)for(let k=0;k<4;k++)values[p*4+k]=repair[p]?predict(p,k):source[index(p)+k];
    // Harmonic fill uses surrounding original pixels as fixed boundary values.
    // Initialisation from the fitted field keeps runtime independent of a hole's
    // distance from the boundary and prevents flat median-colour patches.
    for(let iteration=0;iteration<160;iteration++){
      let change=0;
      for(const p of holes)for(let k=0;k<4;k++){
        const next=(values[(p-1)*4+k]+values[(p+1)*4+k]+values[(p-lw)*4+k]+values[(p+lw)*4+k])/4;
        change=Math.max(change,Math.abs(next-values[p*4+k]));values[p*4+k]=next;
      }
      if(change<.08)break;
    }
    for(const p of holes)for(let k=0;k<4;k++)image.data[index(p)+k]=Math.max(0,Math.min(255,values[p*4+k]));
    repaired.push(holes.length);
  }
  if(repaired.some(Boolean))ctx.putImageData(image,0,0);
  return repaired;
}
