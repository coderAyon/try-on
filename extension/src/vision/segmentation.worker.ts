import { Sam2Model, SamModel, AutoProcessor, RawImage, env } from '@huggingface/transformers';

// All weights/runtime files are packaged with the extension. No remote inference.
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = false;
env.useWasmCache = false;
env.localModelPath = new URL('../../vision/models/', self.location.href).href;
env.backends.onnx.wasm!.numThreads = 1;
env.backends.onnx.wasm!.proxy = false;
env.backends.onnx.wasm!.wasmPaths = {
  mjs: new URL('../../vision/wasm/ort-wasm-simd-threaded.asyncify.mjs', self.location.href).href,
  wasm: new URL('../../vision/wasm/ort-wasm-simd-threaded.asyncify.wasm', self.location.href).href,
};

type Runtime = { model: any; processor: any; engine: string };
let loaded: Promise<Runtime> | undefined;
let slimSam: Promise<Runtime> | undefined;

const loadSlimSam = () => slimSam ??= (async () => {
  const [model, processor] = await Promise.all([
    SamModel.from_pretrained('slimsam', { device: 'wasm', dtype: 'q8' }),
    AutoProcessor.from_pretrained('slimsam'),
  ]);
  return { model, processor, engine: 'slimsam-q8-fallback' };
})();

const load = () => loaded ??= (async () => {
  // Prefer SAM 2.1 Tiny on local WebGPU. Its q4f16 weights are bundled with
  // the extension; product pixels never leave the device.
  if ('gpu' in navigator) {
    try {
      const [model, processor] = await Promise.all([
        Sam2Model.from_pretrained('sam2', { device: 'webgpu', dtype: 'q4f16' }),
        AutoProcessor.from_pretrained('sam2'),
      ]);
      return { model, processor, engine: 'sam2.1-hiera-tiny' };
    } catch (error) {
      console.warn('[Lumen AI] SAM 2 WebGPU unavailable; falling back to local SlimSAM.', error);
    }
  }
  return loadSlimSam();
})();

async function segment(data: any, runtime: Runtime) {
  const { id, width: w, height: h, pixels, eyes } = data;
  const { model, processor, engine } = runtime;
  const pad = Math.round(w * .2), W = w + pad * 2, H = h + pad * 2;
  // SAM 2's bundled processor resizes to a square. Letterbox first so a
  // portrait/square source is never stretched into a different lens shape.
  const side = Math.max(W, H), offsetX = Math.floor((side - W) / 2), offsetY = Math.floor((side - H) / 2);
  const rgb = new Uint8ClampedArray(side * side * 3);
  rgb.fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y * w + x) * 4, t = ((y + pad + offsetY) * side + x + pad + offsetX) * 3, a = pixels[s + 3] / 255;
    for (let k = 0; k < 3; k++) rgb[t + k] = pixels[s + k] * a + 255 * (1 - a);
  }

  const raw = new RawImage(rgb, side, side, 3);
  const inputs = await processor(raw);
  const embeddings = await model.get_image_embeddings(inputs);
  const candidates: any[] = [];
  const transfers: ArrayBuffer[] = [];
  try {
    for (const eye of eyes) {
      // Independent lens prompts avoid ambiguous cross-object labels.
      const prompt = await processor(raw, { input_points: [[[eye.x + pad + offsetX, eye.y + pad + offsetY]]] });
      const output = await model({ ...prompt, ...embeddings });
      const masks = (await processor.post_process_masks(
        output.pred_masks, prompt.original_sizes, prompt.reshaped_input_sizes,
      ))[0];
      const options = [];
      for (let m = 0; m < 3; m++) {
        const mask = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          mask[y * w + x] = Number(masks.data[m * side * side + (y + pad + offsetY) * side + x + pad + offsetX] > 0);
        }
        options.push({ mask, score: Number(output.iou_scores.data[m]) });
        transfers.push(mask.buffer);
      }
      candidates.push(options);
      Object.values(output).forEach((tensor: any) => tensor?.dispose?.());
      Object.values(prompt).forEach((tensor: any) => tensor?.dispose?.());
    }
    return { id, width: w, height: h, candidates, engine, transfers };
  } finally {
    Object.values(embeddings).forEach((tensor: any) => tensor?.dispose?.());
    Object.values(inputs).forEach((tensor: any) => tensor?.dispose?.());
  }
}

self.onmessage = async ({ data }) => {
  try {
    let runtime = await load();
    let result;
    try {
      result = await segment(data, runtime);
    } catch (error) {
      // Some WebGPU adapters expose the API but cannot allocate/run this model.
      // Fall back once and keep using SlimSAM for this worker session.
      if (runtime.engine !== 'sam2.1-hiera-tiny') throw error;
      console.warn('[Lumen AI] SAM 2 inference failed; switching to local SlimSAM.', error);
      runtime = await loadSlimSam();
      loaded = Promise.resolve(runtime);
      result = await segment(data, runtime);
    }
    self.postMessage(
      { id: result.id, width: result.width, height: result.height, candidates: result.candidates, engine: result.engine },
      { transfer: result.transfers },
    );
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};
