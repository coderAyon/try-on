import { applyCameraMaterials } from '../shared-ar/cameraMaterials';
export { applyCameraMaterials } from '../shared-ar/cameraMaterials';
import type { SunglassesProduct } from '../types';
import { loadEyewearCADModel } from './cadModelManager';
import { EyewearRig } from './landmarkEyewear';

// Warm geometry on user intent; do not download the whole catalog on startup.
const preparations = new Map<string, Promise<void>>();
const keyFor = (product: SunglassesProduct, variant: number) => JSON.stringify([product.id, product.model, product.variants[variant]]);
export function prepareTryOnFrame(product: SunglassesProduct, variant = product.activeVariantIndex || 0): Promise<void> {
  if (product.isExternal || product.customFrameUrl || product.customFrameCutoutUrl) return Promise.resolve();
  const key = keyFor(product, variant);
  let preparation = preparations.get(key);
  if (!preparation) {
    preparation = loadEyewearCADModel(product, product.variants[variant] || product.variants[0])
      .then(model => { const rig = new EyewearRig(model, product.id); rig.dispose(); })
      .catch(error => { preparations.delete(key); throw error; });
    preparations.set(key, preparation);
    if (preparations.size > 6) preparations.delete(preparations.keys().next().value!);
  }
  return preparation;
}
export async function loadTryOnFrame(product: SunglassesProduct, variant: number) {
  const pending = preparations.get(keyFor(product, variant));
  if (pending) await pending.catch(() => undefined);
  const model = await loadEyewearCADModel(product, product.variants[variant] || product.variants[0]);
  applyCameraMaterials(model);
  return model;
}
