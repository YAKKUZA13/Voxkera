/** Render packet fields use backend-neutral typed views and opaque numeric IDs. */
export interface RenderGeometry {
  readonly positions: Float32Array<ArrayBuffer>;
  readonly indices: Uint32Array<ArrayBuffer>;
}

export interface RenderMaterial {
  readonly rgba: readonly [red: number, green: number, blue: number, alpha: number];
}

export interface RenderInstanceGroup {
  readonly id: number;
  readonly geometryId: number;
  readonly materialId: number;
  readonly start: number;
  readonly count: number;
  readonly distantGeometryId?: number;
}

export interface RenderArticulation {
  /** One parent row per part. A root has parent -1. */
  readonly parents: Int32Array<ArrayBuffer>;
  /** Per-part pitch, yaw, roll amplitudes and phase, all in radians. */
  readonly joints: Float32Array<ArrayBuffer>;
}

export interface RenderInstanceTable {
  readonly ids: Uint32Array<ArrayBuffer>;
  readonly matrices: Float32Array<ArrayBuffer>;
  /** One contiguous (x,y,z,radius) sphere per instance. Local to the part when articulated. */
  readonly bounds: Float32Array<ArrayBuffer>;
  readonly live: Uint8Array<ArrayBuffer>;
  readonly groupByRow: Uint32Array<ArrayBuffer>;
  readonly groups: readonly RenderInstanceGroup[];
  /** When set, matrices are local to the row's parent. */
  readonly articulation?: RenderArticulation;
}

export interface RenderTerrainChunk {
  readonly id: number;
  readonly revision: number;
  readonly origin: readonly [number, number, number];
  readonly side: 16 | 32 | 64;
  /** One cell of neighboring occupancy and material on every side. */
  readonly halo: Uint8Array<ArrayBuffer>;
}

export interface RenderWorldPacket {
  readonly geometry: (id: number) => RenderGeometry;
  readonly material: (id: number) => RenderMaterial;
  readonly instances: RenderInstanceTable;
  readonly terrain?: readonly RenderTerrainChunk[];
}

export interface RenderFrameCommand {
  /** Column-major view projection using zero-to-one clip depth. */
  readonly viewProjection: Float32Array<ArrayBuffer>;
  /** Six inward world-space frustum planes, each (x,y,z,d). */
  readonly planes: Float32Array<ArrayBuffer>;
  readonly seconds: number;
  readonly viewOrigin?: readonly [number, number, number];
}

export interface RenderCapabilities {
  readonly backend: 'webgpu' | 'webgl2';
  readonly residentCulling: boolean;
  readonly indirectDraws: boolean;
  readonly gpuAnimation: boolean;
  readonly gpuLod: boolean;
  readonly timestampQueries: boolean;
  readonly gpuTerrain: boolean;
}

export interface RenderSubmission {
  readonly submittedAt: number;
  readonly drawCalls: number;
  readonly dispatches: number;
  readonly uploadBytes: number | null;
  readonly readbackBytes: number;
}

export interface RenderBackend {
  readonly capabilities: RenderCapabilities;
  readonly lost: Promise<{ readonly reason: string }>;
  submit(command: RenderFrameCommand): Promise<RenderSubmission>;
  updateTerrain(chunks: readonly RenderTerrainChunk[]): number;
  dispose(): void;
}
