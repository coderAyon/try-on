import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildImageTemple } from '../src/shared-ar/imageTemples';
import type { ImageLensRegion } from '../src/shared-ar/imageFrontAnalysis';

const path=new THREE.CatmullRomCurve3([new THREE.Vector3(-4,0,-.4),new THREE.Vector3(-4.1,0,-2),new THREE.Vector3(-3.9,-.2,-6)]);
const lens=(thickness:number):ImageLensRegion=>({center:{x:100,y:100},color:[30,30,30],opacity:.8,
 outer:Array.from({length:128},(_,i)=>({x:100+Math.cos(i*Math.PI/64)*80,y:100+Math.sin(i*Math.PI/64)*65})),
 inner:Array.from({length:128},(_,i)=>({x:100+Math.cos(i*Math.PI/64)*(80-thickness),y:100+Math.sin(i*Math.PI/64)*(65-thickness)}))});
const metal=buildImageTemple(path,lens(2),.022,-1);
const acetate=buildImageTemple(path,lens(12),.022,-1);
assert(acetate.userData.height>metal.userData.height*3,'broad source rims produce proportionally broad arms');
for(const section of [metal,acetate]){
 const edges=new Map<string,number>();const indices=section.index!;
 for(let i=0;i<indices.count;i+=3)for(let j=0;j<3;j++){
  const a=indices.getX(i+j),b=indices.getX(i+(j+1)%3),key=a<b?`${a}:${b}`:`${b}:${a}`;
  edges.set(key,(edges.get(key)??0)+1);
 }
 assert([...edges.values()].every(count=>count===2),'arm is a closed manifold solid');
 for(const attr of ['position','normal','uv'])assert(Array.from(section.getAttribute(attr).array).every(Number.isFinite),`finite ${attr}`);
 section.dispose();
}
console.log('PASS: source-measured metal/acetate sections; capped manifold temple sweeps with finite normals/UVs');
