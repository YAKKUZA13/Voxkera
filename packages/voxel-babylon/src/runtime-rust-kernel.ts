import { createPreparedGreedyMesher, type DenseKernelInput } from '@voxkera/voxel-core';

export type RuntimeWasmBackend = 'wasm-scalar' | 'wasm-simd' | 'wasm-rayon';
export type RuntimeWasmKernels = Readonly<Partial<Record<RuntimeWasmBackend, string | URL>>>;
export type RuntimeWasmKernel = { backend: RuntimeWasmBackend; url: string };

type MaskKernel = {
  reserve(cells: number, palette: number): boolean;
  cells_ptr(): number;
  palette_ptr(): number;
  build(x: number, y: number, z: number, flat: boolean): boolean;
  output_ptr(): number;
  output_words(): number;
};
type RustModule = {
  default(): Promise<unknown>;
  MaskKernel: new () => MaskKernel;
  wasm_memory(): WebAssembly.Memory;
  initThreadPool?(count: number): Promise<unknown>;
};

/** Bridges the V05 rectangle ABI. Workers retain one allocator and consume the borrowed plan before re-entry. */
export async function openRustGreedyMesher({ backend, url }: RuntimeWasmKernel) {
  const module: RustModule = await import(/* @vite-ignore */ url);
  await module.default();
  if (backend === 'wasm-rayon') {
    if (!module.initThreadPool) throw new Error('Configured Rust module does not expose a Rayon pool');
    await module.initThreadPool(2);
  }
  const memory = module.wasm_memory();
  const shared = typeof SharedArrayBuffer !== 'undefined' && memory.buffer instanceof SharedArrayBuffer;
  if (shared !== (backend === 'wasm-rayon')) throw new Error('Rust greedy module has incompatible memory');
  const kernel = new module.MaskKernel();
  let dispatches = 0, copiedInputBytes = 0;
  const mesher = createPreparedGreedyMesher(({ cells, metadata, size, flat }: DenseKernelInput) => {
    if (!kernel.reserve(cells.length, metadata.length)) throw new RangeError('Rust greedy input exceeds its capacity');
    new Uint32Array(memory.buffer, kernel.cells_ptr(), cells.length).set(cells);
    new Float64Array(memory.buffer, kernel.palette_ptr(), metadata.length).set(metadata);
    if (!kernel.build(...size, flat)) throw new Error('Rust greedy kernel rejected the voxel grid');
    dispatches++;
    copiedInputBytes += cells.length * 4 + metadata.byteLength;
    return new Uint32Array(memory.buffer, kernel.output_ptr(), kernel.output_words());
  });
  return { mesher, stats: () => ({ dispatches, copiedInputBytes, residentBytes: memory.buffer.byteLength }) };
}
