import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { eyewearPose, StableEyewearPose } from '../src/utils/landmarkEyewear';

// Diagnostic, not a visual quality claim. Run with `npx tsx scripts/measure-pose-stability.ts`.
// Synthetic rigid landmarks isolate temporal filtering from detector accuracy.
type Input = { pitch?: number; yaw?: number; roll?: number; x?: number; y?: number; z?: number; scale?: number };
const basePoints = [
  [10,0,130,-20],[152,0,-160,-20],[168,0,25,10],
  [33,-75,0,0],[133,-45,0,0],[263,75,0,0],[362,45,0,0],
  [127,-135,5,-35],[356,135,5,-35],[234,-140,-30,-20],[454,140,-30,-20],
  [46,-65,25,0],[53,-55,25,0],[52,-45,25,0],
  [276,65,25,0],[283,55,25,0],[282,45,25,0],
];
function pose(input: Input = {}) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(input.pitch || 0, input.yaw || 0, input.roll || 0, 'YXZ'));
  const offset = new THREE.Vector3(input.x || 0, input.y || 0, input.z || 0);
  const points = Array.from({ length:468 }, () => ({ x:.5, y:.5, z:0 }));
  for (const [i,x,y,z] of basePoints) {
    const p = new THREE.Vector3(x,y,z).multiplyScalar(input.scale || 1).applyQuaternion(q).add(offset);
    points[i] = { x:.5+p.x/640, y:.5-p.y/480, z:-p.z/640 };
  }
  return eyewearPose(points,640,480)!;
}
const degrees = (r:number) => r * 180 / Math.PI;
const round = (n:number) => Number(n.toFixed(4));
const rms = (a:number[]) => Math.sqrt(a.reduce((s,n)=>s+n*n,0)/a.length);
const random = (seed:number) => () => { seed=(1664525*seed+1013904223)>>>0; return seed/4294967296-.5; };

function stationary(fps:number) {
  const filter = new StableEyewearPose(), noise=random(329);
  const clean=pose(), rawRot:number[]=[], filteredRot:number[]=[], rawPos:number[]=[], filteredPos:number[]=[], rawScale:number[]=[], filteredScale:number[]=[];
  filter.update(clean,0);
  for(let i=1;i<=fps*8;i++) {
    const raw=pose({ pitch:noise()*.04, yaw:noise()*.04, roll:noise()*.025, x:noise()*2, y:noise()*2, z:noise()*2, scale:1+noise()*.015 });
    const fit=filter.update(raw,i*1000/fps);
    if(i<fps*2)continue;
    rawRot.push(degrees(raw.quaternion.angleTo(clean.quaternion))); filteredRot.push(degrees(fit.quaternion.angleTo(clean.quaternion)));
    rawPos.push(raw.bridge.distanceTo(clean.bridge)); filteredPos.push(fit.bridge.distanceTo(clean.bridge));
    rawScale.push((raw.eyeSpan/clean.eyeSpan-1)*100); filteredScale.push((fit.eyeSpan/clean.eyeSpan-1)*100);
  }
  return { fps, rotationRmsDeg:[round(rms(rawRot)),round(rms(filteredRot))], bridgeRmsPx:[round(rms(rawPos)),round(rms(filteredPos))], scaleRmsPercent:[round(rms(rawScale)),round(rms(filteredScale))] };
}
function movement(fps:number) {
  const filter=new StableEyewearPose(), position:number[]=[], rotation:number[]=[], scales:number[]=[];
  for(let i=0;i<=fps*8;i++) {
    const t=i/fps;
    const raw=pose({pitch:.30*Math.sin(t*1.8),yaw:.45*Math.sin(t*1.35),roll:.05*Math.sin(t),x:15*Math.sin(t*1.4),y:10*Math.sin(t*1.7),z:7*Math.sin(t*1.2),scale:1+.15*Math.sin(t*1.1)});
    const fit=filter.update(raw,i*1000/fps);
    if(i<fps)continue;
    position.push(fit.bridge.distanceTo(raw.bridge));rotation.push(degrees(fit.quaternion.angleTo(raw.quaternion)));scales.push(Math.abs(fit.eyeSpan/raw.eyeSpan-1)*100);
  }
  return { fps, bridgeRmsPx:round(rms(position)),bridgeMaxPx:round(Math.max(...position)),rotationRmsDeg:round(rms(rotation)),rotationMaxDeg:round(Math.max(...rotation)),scaleMaxPercent:round(Math.max(...scales)) };
}
function spike(fps:number, name:string, input:Input, count:number, alternating=false) {
  const filter=new StableEyewearPose(), clean=pose();let maxBridge=0,maxRotation=0,maxScale=0;
  const sample=(i:number)=> {
    const active=i>=fps&&i<fps+count,sign=alternating&&(i-fps)%2?-1:1;
    const disturbed=Object.fromEntries(Object.entries(input).map(([k,v])=>[k,k==='scale'?1+(v!-1)*sign:v!*sign]));
    return pose(active?disturbed:{});
  };
  let lastBad=0;
  for(let i=0;i<=fps*2;i++) {
    const fit=filter.update(sample(i),i*1000/fps);
    if(i<fps)continue;
    const bridge=fit.bridge.distanceTo(clean.bridge),rotation=degrees(fit.quaternion.angleTo(clean.quaternion)),scale=Math.abs(fit.eyeSpan/clean.eyeSpan-1)*100;
    maxBridge=Math.max(maxBridge,bridge);maxRotation=Math.max(maxRotation,rotation);maxScale=Math.max(maxScale,scale);
    if(bridge>.5||rotation>.5||scale>.5)lastBad=i;
  }
  return {fps,name,count,alternating,maxBridgePx:round(maxBridge),maxRotationDeg:round(maxRotation),maxScalePercent:round(maxScale),recoveryMs:round(Math.max(0,lastBad-(fps+count-1))*1000/fps)};
}
function step(fps:number) {
  const filter=new StableEyewearPose(), clean=pose(), target=pose({yaw:.75,x:60,z:30,scale:1.2});let reached:number|null=null;
  for(let i=0;i<=fps*2;i++) {
    const fit=filter.update(i<fps?pose():pose({yaw:.75,x:60,z:30,scale:1.2}),i*1000/fps);
    if(i>=fps&&reached===null&&fit.bridge.distanceTo(target.bridge)<clean.bridge.distanceTo(target.bridge)*.1&&fit.quaternion.angleTo(target.quaternion)<clean.quaternion.angleTo(target.quaternion)*.1)reached=(i-fps)*1000/fps;
  }
  return {fps,timeTo90PercentMs:reached===null?null:round(reached)};
}

const frames=[20,30,60];
const cases:[string,Input][]=[['yaw gross',{yaw:.75}],['pitch gross',{pitch:.75}],['roll gross',{roll:.75}],['translation gross',{x:60}],['depth gross',{z:60}],['scale gross',{scale:1.4}],['yaw moderate',{yaw:.12}],['pitch moderate',{pitch:.12}],['translation moderate',{x:8}],['depth moderate',{z:8}]];
const report={input:'Synthetic known rigid 468-landmark sequence; no live-camera claim.',stationary:frames.map(stationary),movement:frames.map(movement),coherentStep:frames.map(step),spikes:frames.flatMap(fps=>cases.flatMap(([name,input])=>[spike(fps,name,input,1),spike(fps,name,input,3),spike(fps,name,input,3,true)]))};
for(const result of report.stationary) {
  assert(result.rotationRmsDeg[1]<result.rotationRmsDeg[0],'Filter increases stationary rotation RMS');
  assert(result.bridgeRmsPx[1]<result.bridgeRmsPx[0],'Filter increases stationary bridge RMS');
}
fs.mkdirSync('scratch',{recursive:true});fs.writeFileSync('scratch/pose-stability-audit.json',JSON.stringify(report,null,2));
for (const result of report.spikes.filter(r => r.count === 1 || r.alternating)) {
  assert(result.maxRotationDeg < .5, `Isolated ${result.name} spike leaked ${result.maxRotationDeg} degrees at ${result.fps} FPS`);
  assert(result.maxBridgePx < .5, `Isolated ${result.name} spike leaked ${result.maxBridgePx} pixels at ${result.fps} FPS`);
}
for (const result of report.movement) {
  assert(result.bridgeMaxPx < 2, 'Denoising introduced translation lag');
  assert(result.rotationMaxDeg < 2, 'Denoising introduced angular lag');
}
for (const result of report.coherentStep) assert(result.timeTo90PercentMs !== null && result.timeTo90PercentMs < 250, 'Corroborated fast movement stayed frozen');
console.log(JSON.stringify({stationary:report.stationary,movement:report.movement,coherentStep:report.coherentStep,spikesAt30Fps:report.spikes.filter(r=>r.fps===30)},null,2));
