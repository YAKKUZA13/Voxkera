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

export interface RenderInstanceTable {
  readonly ids: Uint32Array<ArrayBuffer>;
  readonly matrices: Float32Array<ArrayBuffer>;
  /** One contiguous (x,y,z,radius) sphere per instance. */
  readonly bounds: Float32Array<ArrayBuffer>;
  readonly live: Uint8Array<ArrayBuffer>;
  readonly groupByRow: Uint32Array<ArrayBuffer>;
  readonly groups: readonly RenderInstanceGroup[];
}

export interface RenderWorldPacket {
  readonly geometry: (id: number) => RenderGeometry;
  readonly material: (id: number) => RenderMaterial;
  readonly instances: RenderInstanceTable;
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
  dispose(): void;
}
