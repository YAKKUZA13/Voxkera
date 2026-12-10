import { Engine } from '@babylonjs/core/Engines/engine.js';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js';

export async function createTerrainEngine(original: HTMLCanvasElement, requested: string | null) {
  let canvas = original;
  let engine: AbstractEngine | undefined;
  let backend: 'webgpu' | 'webgl' = 'webgl';
  let fallback: string | undefined;
  if (requested === 'webgpu') {
    try {
      const { WebGPUEngine } = await import('@babylonjs/core/Engines/webgpuEngine.js');
      if (!await WebGPUEngine.IsSupportedAsync) throw new Error('WebGPU adapter unavailable');
      const candidate = new WebGPUEngine(canvas, { antialias: true });
      try {
        await candidate.initAsync();
        engine = candidate;
        backend = 'webgpu';
      } catch (error) {
        candidate.dispose();
        // A canvas previously bound to WebGPU cannot be opened through WebGL.
        canvas = original.cloneNode(false) as HTMLCanvasElement;
        original.replaceWith(canvas);
        throw error;
      }
    } catch (error) {
      fallback = error instanceof Error ? error.message : String(error);
    }
  }
  engine ??= new Engine(canvas, true);
  if (backend === 'webgpu') {
    engine.onContextLostObservable.addOnce(() => {
      const url = new URL(location.href);
      url.searchParams.set('renderer', 'webgl');
      url.searchParams.set('renderer-fallback', 'device-lost');
      location.replace(url.href);
    });
  }
  canvas.dataset.renderer = backend;
  if (fallback) canvas.dataset.rendererFallback = fallback;
  return { canvas, engine, webgl: engine instanceof Engine ? engine : undefined };
}
