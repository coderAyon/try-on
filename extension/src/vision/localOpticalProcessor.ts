import type { EyewearGeometryInput } from '../../../src/shared-ar/ParametricEyewearBuilder';
import type { ImageLensRegion } from '../../../src/shared-ar/imageFrontAnalysis';
import { refineOpticalGeometry, type OpticalSegmentation } from '../../../src/shared-ar/neuralOpticalRefinement';

function estimateLensAnchors(geometry:EyewearGeometryInput):ImageLensRegion[]|null {
  const span=geometry.lensSpan;
  if(!Number.isFinite(span)||span<24||!Number.isFinite(geometry.bridge.x)||!Number.isFinite(geometry.opticalPupilY))return null;
  const halfWidth=span*.37,halfHeight=span*.27,count=128;
  return [-1,1].map(side=>{
    const center={x:geometry.bridge.x+side*span*.5,y:geometry.opticalPupilY};
    const contour=(scale:number)=>Array.from({length:count},(_,i)=>{
      const angle=i*Math.PI*2/count;
      return {x:center.x+Math.cos(angle)*halfWidth*scale,y:center.y+Math.sin(angle)*halfHeight*scale};
    });
    return {center,outer:contour(1),inner:contour(.90),color:[96,96,96] as [number,number,number],opacity:.7};
  });
}

/** One worker per mirror; cancellation releases inference memory immediately. */
export class LocalOpticalProcessor {
  private worker:Worker|null=null;
  private active:{id:number;reject:(reason:Error)=>void;timer:ReturnType<typeof setTimeout>}|null=null;
  private serial=0;
  private cache=new Map<string,OpticalSegmentation>();

  cancel() {
    if(this.active){clearTimeout(this.active.timer);this.active.reject(new Error('Frame preparation cancelled.'));this.active=null;
      this.worker?.terminate();this.worker=null;
    }
    this.serial++;
  }
  dispose(){this.cancel();this.worker?.terminate();this.worker=null;this.cache.clear();}

  async prepare(canvas:HTMLCanvasElement,geometry:EyewearGeometryInput) {
    const estimatedAnchors=!geometry.lenses||geometry.lenses.length!==2;
    const lenses=estimatedAnchors?estimateLensAnchors(geometry):geometry.lenses;
    if(!lenses)return {canvas,geometry,processing:'skipped-invalid-optical-anchors'};
    const guidedGeometry={...geometry,lenses};
    this.cancel();const id=++this.serial;
    const {width,height}=canvas;
    const pixels=canvas.getContext('2d',{willReadFrequently:true})!.getImageData(0,0,width,height).data;
    const digest=await crypto.subtle.digest('SHA-256',pixels);
    const promptKey=lenses.map(l=>`${l.center.x.toFixed(1)},${l.center.y.toFixed(1)}`).join(';');
    const key=width+'x'+height+':'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')+':'+promptKey;
    if(id!==this.serial)throw new Error('Frame preparation cancelled.');
    let segmentation=this.cache.get(key);
    if(!segmentation){
      this.worker??=new Worker(new URL('./segmentation.worker.ts',import.meta.url),{type:'module'});
      const worker=this.worker;
      segmentation=await new Promise<OpticalSegmentation>((resolve,reject)=>{
        const finish=()=>{if(this.active?.id===id){clearTimeout(this.active.timer);this.active=null;}};
        const timer=setTimeout(()=>{finish();worker.terminate();if(this.worker===worker)this.worker=null;reject(new Error('Local AI preparation exceeded one minute.'));},60000);
        this.active={id,reject,timer};
        worker.onmessage=({data})=>{
          if(data.id!==id||id!==this.serial)return;
          finish();if(data.error){worker.terminate();if(this.worker===worker)this.worker=null;reject(new Error(data.error));}else resolve(data);
        };
        worker.onerror=event=>{finish();worker.terminate();if(this.worker===worker)this.worker=null;reject(new Error(event.message||'Local AI worker failed.'));};
        worker.postMessage({id,width,height,pixels,eyes:lenses.map(l=>l.center)},[pixels.buffer]);
      });
      if(this.cache.size>=3)this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key,segmentation);
    }
    if(id!==this.serial)throw new Error('Frame preparation cancelled.');
    const refined=refineOpticalGeometry(canvas,guidedGeometry,segmentation);
    const engine=segmentation.engine||'local-segmentation-engine-unknown';
    return {...(refined||{canvas,geometry}),processing:refined?`refined:${engine}${estimatedAnchors?':estimated-anchors':''}`:`mask-rejected:${engine}${estimatedAnchors?':estimated-anchors':''}`};
  }
}
