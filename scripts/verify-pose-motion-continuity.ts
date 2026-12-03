import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { eyewearPose, StableEyewearPose } from '../src/utils/landmarkEyewear';

// Rigid synthetic poses isolate filter stalls from detector accuracy/render time.
const points = [[10,0,130,-20],[152,0,-160,-20],[168,0,25,10],
  [33,-75,0,0],[133,-45,0,0],[263,75,0,0],[362,45,0,0],
  [127,-135,5,-35],[356,135,5,-35],[234,-140,-30,-20],[454,140,-30,-20],
  [46,-65,25,0],[53,-55,25,0],[52,-45,25,0],[276,65,25,0],[283,55,25,0],[282,45,25,0]];
function pose(yaw: number, x = 0) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0,yaw,0,'YXZ'));
  const landmarks = Array.from({length:468},()=>({x:.5,y:.5,z:0}));
  for (const [i,px,py,pz] of points) {
    const p = new THREE.Vector3(px,py,pz).applyQuaternion(q);
    landmarks[i] = {x:.5+(p.x+x)/640,y:.5-p.y/480,z:-p.z/640};
  }
  return eyewearPose(landmarks,640,480)!;
}
const round = (n:number)=>Number(n.toFixed(4));
function run(fps:number, variable=false, translate=false) {
  const filter = new StableEyewearPose();
  let time=0, previous=filter.update(pose(0),0), previousRaw=pose(0), held=0, maxHeld=0, heldFrames=0, maxLag=0, movingFrames=0;
  const intervals = variable ? [.65,1.55,.85,1.3,.65] : [1];
  for (let frame=1;time<9000;frame++) {
    time += 1000/fps*intervals[frame%intervals.length];
    // Repeated motion onset, fast sustained turns, smooth reversal, and rest.
    const phase=(time/1000)%3;
    const amount=phase<1 ? 0 : .72*Math.sin((phase-1)*Math.PI);
    const raw = pose(translate ? 0 : amount,translate ? amount*65 : 0);
    const fit = filter.update(raw,time);
    const rawStep=translate ? raw.bridge.distanceTo(previousRaw.bridge) : raw.quaternion.angleTo(previousRaw.quaternion);
    const step=translate ? fit.bridge.distanceTo(previous.bridge) : fit.quaternion.angleTo(previous.quaternion);
    const lag=translate ? fit.bridge.distanceTo(raw.bridge) : fit.quaternion.angleTo(raw.quaternion)*180/Math.PI;
    if (rawStep > (translate ? .5 : .01)) {
      movingFrames++;
      if(step<1e-6){held++;heldFrames++;}else held=0;
      maxHeld=Math.max(maxHeld,held);maxLag=Math.max(maxLag,lag);
    } else held=0;
    previous=fit;previousRaw=raw;
  }
  return {fps,variable,channel:translate?'translation':'rotation',movingFrames,heldFrames,maxConsecutiveHeld:maxHeld,maxLag:round(maxLag)};
}
const results=[12,15,20,30,60].flatMap(fps=>[false,true].flatMap(variable=>[run(fps,variable),run(fps,variable,true)]));
fs.mkdirSync('scratch',{recursive:true});
fs.writeFileSync('scratch/pose-motion-continuity.json',JSON.stringify(results,null,2));
console.table(results);
for(const result of results) {
  assert(result.maxConsecutiveHeld<=1, `${result.channel} freezes for ${result.maxConsecutiveHeld} consecutive moving frames at ${result.fps} FPS (variable=${result.variable})`);
  assert(result.heldFrames<=6, `${result.channel} repeatedly gates coherent movement at ${result.fps} FPS`);
}
