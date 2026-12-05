import { SpatialHashXZ, type SpatialItemXZ } from '@voxkera/engine-terrain';

export const cellSize = 4;
export const regionSize = 32;
export const maxItemRadius = 12;

type Circle = Omit<SpatialItemXZ, 'id'>;
type Layout = 'owners' | 'halo';
type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number };

function bounds({ x, z, radius }: Circle, width: number, padding = 0): Bounds {
  const reach = radius + padding;
  return {
    minX: Math.floor((x - reach) / width), minZ: Math.floor((z - reach) / width),
    maxX: Math.floor((x + reach) / width), maxZ: Math.floor((z + reach) / width),
  };
}

function* keys(range: Bounds) {
  for (let x = range.minX; x <= range.maxX; x++) {
    for (let z = range.minZ; z <= range.maxZ; z++) yield `${x},${z}`;
  }
}

const compareId = (a: SpatialItemXZ, b: SpatialItemXZ) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function merge(parts: SpatialItemXZ[][]) {
  if (parts.length <= 1) return parts[0] ?? [];
  const unique = new Map<string, SpatialItemXZ>();
  for (const part of parts) for (const item of part) unique.set(item.id, item);
  return [...unique.values()].sort(compareId);
}

/** Bounded fixtures run through public, equally sized local hashes. */
export class RegionalSpatialXZ {
  private readonly regions = new Map<string, SpatialHashXZ<SpatialItemXZ>>();
  private readonly entries = new Map<string, string[]>();

  constructor(private readonly layout: Layout) {}

  insert(item: SpatialItemXZ) {
    if (item.radius < 0 || item.radius > maxItemRadius || !Number.isFinite(item.radius)) {
      throw new RangeError('outside the fixture radius limit');
    }
    const membership = [...keys(bounds(this.layout === 'halo' ? item : { ...item, radius: 0 }, regionSize))];
    this.remove(item.id);
    for (const key of membership) {
      let local = this.regions.get(key);
      if (!local) {
        local = new SpatialHashXZ(cellSize);
        this.regions.set(key, local);
      }
      local.insert(item);
    }
    this.entries.set(item.id, membership);
  }

  remove(id: string) {
    const membership = this.entries.get(id);
    if (!membership) return false;
    for (const key of membership) {
      const local = this.regions.get(key)!;
      local.remove(id);
      if (local.size === 0) this.regions.delete(key);
    }
    this.entries.delete(id);
    return true;
  }

  private route(probe: Circle) {
    // Sharing a broadphase cell extends the geometric reach by less than one cell.
    const padding = this.layout === 'owners' ? maxItemRadius + cellSize : 0;
    const parts: SpatialItemXZ[][] = [];
    let visited = 0, searched = 0, candidates = 0;
    for (const key of keys(bounds(probe, regionSize, padding))) {
      visited++;
      const local = this.regions.get(key);
      if (!local) continue;
      searched++;
      const part = local.query(probe.x, probe.z, probe.radius);
      if (part.length === 0) continue;
      candidates += part.length;
      parts.push(part);
    }
    return { parts, visited, searched, candidates };
  }

  query(x: number, z: number, radius: number) {
    return merge(this.route({ x, z, radius }).parts);
  }

  diagnose(probe: Circle) {
    const started = performance.now();
    const { parts, visited, searched, candidates } = this.route(probe);
    const routed = performance.now();
    const result = merge(parts);
    return { routeMs: routed - started, mergeMs: performance.now() - routed,
      visited, searched, candidates, duplicates: candidates - result.length };
  }

  stats() {
    let itemReferences = 0, cellReferences = 0;
    for (const local of this.regions.values()) {
      itemReferences += local.size;
      for (const item of local.all()) cellReferences += cellReferenceCount(item);
    }
    return { regions: this.regions.size, itemReferences, cellReferences };
  }
}

export function cellReferenceCount(item: Circle) {
  const { minX, minZ, maxX, maxZ } = bounds(item, cellSize);
  return (maxX - minX + 1) * (maxZ - minZ + 1);
}
