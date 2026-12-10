/** Negotiated capabilities refer to a particular workload and execution host. */
export type ComputeBackendId =
  | 'typescript' | 'worker-transfer' | 'worker-shared'
  | 'wasm-scalar' | 'wasm-simd' | 'wasm-rayon' | 'webgpu' | 'arv';

export interface ComputeBackendCapability {
  readonly id: ComputeBackendId;
  readonly available: boolean;
  readonly reason?: string;
}

export type PreparationPriority = 'interactive' | 'normal' | 'background';
export interface PreparationPolicy<Backend extends ComputeBackendId = ComputeBackendId> {
  /** Pins a backend for diagnostics. An unavailable pinned backend is an error. */
  readonly backend?: Backend;
}

export interface PublicationPolicy {
  readonly frameBudgetMs: number;
  /** Optional bound on renderer work waiting for the next frame budget. */
  readonly maxQueuedSteps?: number;
}

export interface PreparedResourceLease<Packet> {
  readonly packet: Packet;
  readonly byteLength: number;
  /** Relinquishes the reservation once publication or cancellation has settled. */
  release(): void;
}

/** Transportable storage shared by character and terrain packets. Offsets and ownership are adapter-specific. */
export interface PreparedGeometryBuffers {
  readonly positions: Float32Array<ArrayBuffer>;
  readonly normals: Float32Array<ArrayBuffer>;
  readonly colors: Float32Array<ArrayBuffer>;
  readonly indices: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
}
