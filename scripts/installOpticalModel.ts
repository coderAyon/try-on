import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const revision = '5850ab45f587c112167512ffef949107115e26a0';
const output=path.resolve('public/vision/models/slimsam');
const files=['config.json','preprocessor_config.json','onnx/vision_encoder_quantized.onnx','onnx/prompt_encoder_mask_decoder_quantized.onnx'];
const hashes:Record<string,string>={};
let previous:any;
try { previous=JSON.parse(await fs.readFile(path.join(output,'SOURCE.json'),'utf8')); } catch {}
for(const file of files){
  const target=path.join(output,file);
  try {
    const hash=createHash('sha256').update(await fs.readFile(target)).digest('hex');
    if(previous?.revision===revision&&previous.sha256[file]===hash){hashes[file]=hash;continue;}
  } catch {}
  const response=await fetch(`https://huggingface.co/Xenova/slimsam-77-uniform/resolve/${revision}/${file}`,{signal:AbortSignal.timeout(120000)});
  if(!response.ok)throw new Error(`Model download failed: ${file} (${response.status})`);
  const bytes=Buffer.from(await response.arrayBuffer());
  await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes);
  hashes[file]=createHash('sha256').update(bytes).digest('hex');
  console.log(file,bytes.length);
}
const license=await fetch('https://www.apache.org/licenses/LICENSE-2.0.txt');
if(!license.ok)throw new Error('Model license download failed');
await fs.writeFile(path.join(output,'LICENSE.txt'),await license.text());
await fs.writeFile(path.join(output,'SOURCE.json'),JSON.stringify({model:'Xenova/slimsam-77-uniform',revision,license:'Apache-2.0',source:'https://huggingface.co/Xenova/slimsam-77-uniform',purpose:'Local prompted optical segmentation; not image generation or 3D reconstruction',sha256:hashes},null,2)+'\n');

// SAM 2.1 Hiera-Tiny, q4f16 ONNX. Keep this browser model pinned and local so
// image masks do not require a hosted inference API or send product images away.
const sam2Revision='630200ea93f7566e9d18d0cf78799da1518d3bb3';
const sam2Output=path.resolve('public/vision/models/sam2');
const sam2Files=['config.json','preprocessor_config.json','processor_config.json','onnx/vision_encoder_q4f16.onnx','onnx/vision_encoder_q4f16.onnx_data','onnx/prompt_encoder_mask_decoder_q4f16.onnx','onnx/prompt_encoder_mask_decoder_q4f16.onnx_data'];
const sam2Hashes:Record<string,string>={};
let previousSam2:any;
try { previousSam2=JSON.parse(await fs.readFile(path.join(sam2Output,'SOURCE.json'),'utf8')); } catch {}
for(const file of sam2Files){
  const target=path.join(sam2Output,file);
  try {
    const hash=createHash('sha256').update(await fs.readFile(target)).digest('hex');
    if(previousSam2?.revision===sam2Revision&&previousSam2.sha256[file]===hash){sam2Hashes[file]=hash;continue;}
  } catch {}
  const response=await fetch(`https://huggingface.co/CardAnvilModels/sam2.1-hiera-tiny-ONNX/resolve/${sam2Revision}/${file}`,{signal:AbortSignal.timeout(120000)});
  if(!response.ok)throw new Error(`SAM 2.1 model download failed: ${file} (${response.status})`);
  const bytes=Buffer.from(await response.arrayBuffer());
  await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes);
  sam2Hashes[file]=createHash('sha256').update(bytes).digest('hex');
  console.log('SAM 2.1',file,bytes.length);
}
const sam2License=await fetch(`https://huggingface.co/CardAnvilModels/sam2.1-hiera-tiny-ONNX/resolve/${sam2Revision}/LICENSE`,{signal:AbortSignal.timeout(30000)});
if(!sam2License.ok)throw new Error('SAM 2.1 license download failed');
await fs.writeFile(path.join(sam2Output,'LICENSE.txt'),await sam2License.text());
await fs.writeFile(path.join(sam2Output,'SOURCE.json'),JSON.stringify({model:'facebook/sam2.1-hiera-tiny',onnx:'CardAnvilModels/sam2.1-hiera-tiny-ONNX',revision:sam2Revision,precision:'q4f16',license:'Apache-2.0',source:'https://huggingface.co/CardAnvilModels/sam2.1-hiera-tiny-ONNX',purpose:'Local prompted product-image segmentation; not image generation or 3D reconstruction',sha256:sam2Hashes},null,2)+'\n');
const licenses=path.resolve('public/vision/licenses');await fs.mkdir(licenses,{recursive:true});
await fs.copyFile('node_modules/@huggingface/transformers/LICENSE',path.join(licenses,'transformers-js-LICENSE'));
const ortCommit=(await fs.readFile('node_modules/onnxruntime-web/__commit.txt','utf8')).trim();
const ortLicense=await fetch(`https://raw.githubusercontent.com/microsoft/onnxruntime/${ortCommit}/LICENSE`,{signal:AbortSignal.timeout(30000)});
if(!ortLicense.ok)throw new Error('ONNX Runtime license download failed');
await fs.writeFile(path.join(licenses,'onnxruntime-LICENSE'),await ortLicense.text());
