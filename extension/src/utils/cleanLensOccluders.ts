/** Reconstruct narrow opaque occluders inside translucent lenses from adjacent lens pixels.
 * Original alpha is required: inferred backgrounds cannot distinguish a lens from scenery.
 * Bounds and bilateral support keep the actual rim, bridges and reflections intact.
 */
export function cleanLensOccluders(canvas: HTMLCanvasElement, eyes: Array<{x:number;y:number}>, span:number): number {
 const context=canvas.getContext('2d',{willReadFrequently:true});
 if(!context || eyes.length!==2 || span<30) return 0;
 const image=context.getImageData(0,0,canvas.width,canvas.height);
 const source=new Uint8ClampedArray(image.data), out=image.data, w=canvas.width,h=canvas.height;
 const limit=Math.max(3,Math.min(24,Math.round(span*.075)));
 const lens=(x:number,y:number)=>{
  if(x<2||y<2||x>=w-2||y>=h-2)return false;
  for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){const a=source[((y+dy)*w+x+dx)*4+3];if(a<=32||a>=200)return false;}return true;
 };
 let repaired=0;
 for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++){
  const i=(y*w+x)*4;
  if(source[i+3]<=32 || Math.max(source[i],source[i+1],source[i+2])>125)continue;
  // Only repair within the optical interior. Never touch hinges or the bridge.
  if(!eyes.some(e=>((x-e.x)/(span*.32))**2+((y-e.y)/(span*.27))**2<1))continue;
  let a=0,b=0;
  for(let d=1;d<=limit;d++){
   if(!a&&x-d>=0&&lens(x-d,y))a=d;
   if(!b&&x+d<w&&lens(x+d,y))b=d;
  }
  if(!a||!b||a+b>limit)continue;
  const l=(y*w+x-a)*4,r=(y*w+x+b)*4;
  if(Math.abs(source[l+3]-source[r+3])>55)continue;
  for(let k=0;k<4;k++)out[i+k]=(source[l+k]*b+source[r+k]*a)/(a+b);
  repaired++;
 }
 if(repaired)context.putImageData(image,0,0);
 return repaired;
}
