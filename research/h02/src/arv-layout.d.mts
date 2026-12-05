export function dataOffset(cell: unknown, length: number, stride: number): number;
export function payloadAt(offset: number, fields: number): Float64Array<SharedArrayBuffer>;
export function heapView(offset: number): Int32Array<SharedArrayBuffer>;
export function awaitIdle(workers: number): Promise<void>;
