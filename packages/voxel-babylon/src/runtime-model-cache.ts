import { lodKey } from './character-lod.js';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';
import {
  runtimePacketVersion as version,
  geometryViews,
  packedBytes,
  prepareRuntimeModel,
  snapshotGeometry,
  type RuntimeGeometry,
  type RuntimePreparation,
  type RuntimeRoles,
} from './runtime-model-work.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const MiB = 1024 * 1024;
type Bytes = Uint8Array<ArrayBuffer>;
type Info = Pick<
  RuntimePreparation,
  'rig' | 'minimum' | 'maximum' | 'metrics' | 'lod' | 'rigid' | 'metadataBytes'
> & {
  version: string;
  key: string;
  parts: { name: string; quads: number; ranges: RuntimePreparation['parts'][number]['ranges'] }[];
};

function limit(n: number) {
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new RangeError('Expected a positive integer cache limit');
}

async function digest(data: Bytes) {
  if (!globalThis.crypto?.subtle)
    throw new Error('Runtime model caching requires Web Crypto in a secure context');
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
}

export async function runtimeKey(source: Uint8Array<ArrayBufferLike>, geometry?: RuntimeGeometry) {
  const bytes = source.buffer instanceof ArrayBuffer ? (source as Bytes) : new Uint8Array(source);
  return version + '/' + (await digest(bytes)) + '/' + JSON.stringify(geometry ?? null);
}

function encode(
  key: string,
  packet: RuntimePreparation,
  available: number,
  reserve?: (bytes: number) => void,
) {
  const { rig, minimum, maximum, lod, rigid, metrics, metadataBytes } = packet;
  const info: Info = {
    version,
    key,
    rig,
    minimum,
    maximum,
    lod,
    rigid,
    metrics,
    metadataBytes,
    parts: packet.parts.map(({ name, ranges, indices }) => ({
      name,
      ranges,
      quads: indices.length / 6,
    })),
  };
  const header = encoder.encode(JSON.stringify(info));
  const length = 4 + header.length + packet.geometryBytes;
  if (length > available) return;
  reserve?.(length);
  const data = new Uint8Array(length);
  new DataView(data.buffer).setUint32(0, header.length, true);
  data.set(header, 4);
  let offset = header.length + 4;
  for (const part of packet.parts) {
    const bytes = new Uint8Array(part.positions.buffer);
    data.set(bytes, offset);
    offset += bytes.length;
  }
  if (offset !== length) throw new Error('Runtime geometry byte count mismatch');
  return data;
}

// The only inputs are locally encoded bytes or a copy verified against a
// separately trusted build hash. Check the ABI and layout before any upload.
function inspect(data: Bytes) {
  const end = 4 + new DataView(data.buffer).getUint32(0, true);
  if (end > data.length) throw new Error('Truncated runtime model');
  const info: Info = JSON.parse(decoder.decode(data.subarray(4, end)));
  if (info.version !== version || !info.key.startsWith(version + '/'))
    throw new Error('Incompatible runtime model');
  if (
    !Number.isSafeInteger(info.metadataBytes) ||
    info.metadataBytes <= 0 ||
    info.metadataBytes > end ||
    !Array.isArray(info.parts) ||
    !info.parts.length ||
    info.parts.length > 256
  )
    throw new Error('Invalid runtime metadata');
  const names = new Set<string>();
  const known = new Set(info.rig.parts.map((p) => p.id));
  for (const s of info.lod?.switches ?? []) {
    if (!known.has(s.part) || (s.level !== 1 && s.level !== 2)) throw new Error('Invalid prepared LOD');
    known.add(lodKey(s.part));
  }
  let cursor = end;
  for (const { name, quads, ranges } of info.parts) {
    if (
      names.has(name) ||
      !known.has(name) ||
      !Number.isSafeInteger(quads) ||
      quads <= 0 ||
      quads > data.length / 172
    )
      throw new Error('Invalid prepared part');
    names.add(name);
    let index = 0;
    for (const r of ranges) {
      if (
        r.indexStart !== index ||
        !Number.isInteger(r.indexCount) ||
        r.indexCount <= 0 ||
        r.indexCount % 6 ||
        !Number.isInteger(r.material) ||
        !info.rig.palette[r.material]
      )
        throw new Error('Invalid prepared material range');
      index += r.indexCount;
    }
    if (index !== quads * 6) throw new Error('Incomplete prepared ranges');
    cursor += packedBytes(quads);
  }
  if (info.lod?.switches.some(s => !names.has(s.part) || !names.has(lodKey(s.part))))
    throw new Error('Missing prepared LOD mesh');
  if (cursor !== data.length) throw new Error('Invalid runtime geometry length');
  return { info, end };
}

function decode(data: Bytes, key: string, maxBytes: number): RuntimePreparation {
  const { info, end } = inspect(data);
  if (info.key !== key) throw new Error('Runtime key mismatch');
  const { rig, minimum, maximum, lod, rigid, metrics, metadataBytes } = info;
  const geometryBytes = data.length - end;
  if (geometryBytes + metadataBytes > maxBytes)
    throw new RuntimeModelQuotaError('Cached packet exceeds model reservation');
  let cursor = end;
  const parts = info.parts.map(({ name, ranges, quads }) => {
    const start = cursor;
    cursor += packedBytes(quads);
    // Babylon retains vertex data. Copy once per part, on first upload under
    // the publication budget, rather than copying a whole boss in one task.
    const end = cursor;
    let views: ReturnType<typeof geometryViews> | undefined;
    const own = () => (views ??= geometryViews(data.buffer.slice(start, end), quads));
    return {
      name,
      ranges,
      get positions() {
        return own().positions;
      },
      get normals() {
        return own().normals;
      },
      get colors() {
        return own().colors;
      },
      get indices() {
        return own().indices;
      },
    };
  });
  return {
    version,
    rig,
    minimum,
    maximum,
    lod,
    rigid,
    parts,
    metrics,
    metadataBytes,
    geometryBytes,
    compileMs: 0,
    meshMs: 0,
    packMs: 0,
    kernel: undefined,
  };
}

export interface RuntimeModelArtifact {
  readonly key: string;
  readonly sha256: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** CPU-only, deterministic offline build. Keep the hash in a trusted manifest. */
export async function precompileRuntimeModel(
  source: Uint8Array,
  options: {
    geometry?: RuntimeGeometry;
    roles?: RuntimeRoles;
    maxSourceBytes?: number;
    maxModelBytes?: number;
  } = {},
): Promise<RuntimeModelArtifact> {
  const { maxSourceBytes = MiB, maxModelBytes = 8 * MiB } = options;
  limit(maxSourceBytes);
  limit(maxModelBytes);
  if (source.byteLength > maxSourceBytes)
    throw new RuntimeModelQuotaError('Recipe exceeds source quota');
  const input = new Uint8Array(source);
  const geometry = snapshotGeometry(options.geometry);
  const packet = prepareRuntimeModel(input, maxModelBytes, options.roles, undefined, geometry);
  const key = await runtimeKey(input, geometry);
  const bytes = encode(key, packet, Infinity)!;
  return { key, bytes, sha256: await digest(bytes) };
}

export interface RuntimeModelCache {
  status(): {
    entries: number;
    bytes: number;
    peakBytes: number;
    pendingBytes: number;
    hits: number;
    misses: number;
    evictions: number;
    rejected: number;
    skipped: number;
  };
  /** Requires an independent trusted digest. Returns false on corruption or ABI mismatch. */
  restore(bytes: Uint8Array, expectedSha256: string): Promise<boolean>;
  invalidate(key: string): void;
  clear(): void;
}
type Access = {
  read(key: string, cap: number): RuntimePreparation | undefined;
  write(key: string, packet: RuntimePreparation): void;
};
const access = new WeakMap<RuntimeModelCache, () => Access>();
export function cacheAdmission(cache: RuntimeModelCache) {
  const admit = access.get(cache);
  if (!admit) throw new TypeError('Expected a Voxkera runtime model cache');
  return admit();
}

/** Caller-owned LRU independent of scene and worker lifetimes. */
export function createRuntimeModelCache({
  maxBytes,
  maxEntries = 32,
}: {
  maxBytes: number;
  maxEntries?: number;
}): RuntimeModelCache {
  limit(maxBytes);
  limit(maxEntries);
  const entries = new Map<string, Bytes>();
  let epoch = 0,
    bytes = 0,
    peakBytes = 0,
    pendingBytes = 0,
    hits = 0,
    misses = 0,
    evictions = 0,
    rejected = 0,
    skipped = 0;
  function remove(key: string) {
    bytes -= entries.get(key)?.byteLength ?? 0;
    entries.delete(key);
  }
  function reserve(length: number) {
    while (bytes + pendingBytes + length > maxBytes) {
      remove(entries.keys().next().value!);
      evictions++;
    }
    peakBytes = Math.max(peakBytes, bytes + pendingBytes + length);
  }
  function put(key: string, data: Bytes) {
    remove(key);
    while (entries.size >= maxEntries) {
      remove(entries.keys().next().value!);
      evictions++;
    }
    entries.set(key, data);
    bytes += data.byteLength;
    peakBytes = Math.max(peakBytes, bytes);
  }
  const cache: RuntimeModelCache = {
    status: () => ({
      entries: entries.size,
      bytes,
      peakBytes,
      pendingBytes,
      hits,
      misses,
      evictions,
      rejected,
      skipped,
    }),
    invalidate(key) {
      epoch++;
      remove(key);
    },
    clear() {
      epoch++;
      entries.clear();
      bytes = 0;
    },
    async restore(input, expected) {
      if (
        !input.byteLength ||
        input.byteLength > maxBytes - pendingBytes ||
        !/^[0-9a-f]{64}$/.test(expected)
      ) {
        rejected++;
        return false;
      }
      reserve(input.byteLength);
      const copy = new Uint8Array(input),
        start = epoch;
      pendingBytes += copy.byteLength;
      try {
        if ((await digest(copy)) !== expected || epoch !== start) {
          rejected++;
          return false;
        }
        const { info } = inspect(copy);
        put(info.key, copy);
        return true;
      } catch {
        rejected++;
        return false;
      } finally {
        pendingBytes -= copy.byteLength;
      }
    },
  };
  access.set(cache, () => {
    const start = epoch;
    return {
      read(key, cap) {
        const data = entries.get(key);
        if (data && start === epoch) {
          try {
            const packet = decode(data, key, cap);
            entries.delete(key);
            entries.set(key, data);
            hits++;
            return packet;
          } catch (error) {
            if (error instanceof RuntimeModelQuotaError) throw error;
            remove(key);
            rejected++;
          }
        }
        misses++;
        return;
      },
      write(key, packet) {
        if (start !== epoch || packet.geometryBytes + packet.metadataBytes > maxBytes) {
          skipped++;
          return;
        }
        const data = encode(key, packet, maxBytes - pendingBytes, reserve);
        if (data) put(key, data);
        else skipped++;
      },
    };
  });
  return cache;
}
