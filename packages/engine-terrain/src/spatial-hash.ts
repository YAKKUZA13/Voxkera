import { GEOMETRY_COORDINATE_LIMIT, type PointXZ } from './sweep.js';

export interface SpatialItemXZ extends PointXZ { readonly id: string; readonly radius: number }
export interface SpatialHashXZOptions {
  maxItems?: number;
  maxCellsPerOperation?: number;
  maxReferences?: number;
}

/** Broadphase candidates, including false positives, in stable lexicographic ID order. */
export class SpatialHashXZ<T extends SpatialItemXZ> {
  private readonly cells = new Map<string, Map<string, T>>();
  private readonly entries = new Map<string, { item: T; keys: string[] }>();
  private references = 0;
  private readonly maxItems: number;
  private readonly maxCells: number;
  private readonly maxReferences: number;
  constructor(readonly cellSize = 4, options: SpatialHashXZOptions = {}) {
    if (!Number.isFinite(cellSize) || cellSize <= 0 || cellSize > GEOMETRY_COORDINATE_LIMIT) throw new RangeError('cellSize must be positive and finite');
    const bounded = (value: number, ceiling: number, name: string) => {
      if (!Number.isSafeInteger(value) || value < 1 || value > ceiling) throw new RangeError(`${name} out of range`);
      return value;
    };
    this.maxItems = bounded(options.maxItems ?? 100000, 1000000, 'maxItems');
    this.maxCells = bounded(options.maxCellsPerOperation ?? 4096, 1000000, 'maxCellsPerOperation');
    this.maxReferences = bounded(options.maxReferences ?? 1000000, 10000000, 'maxReferences');
  }
  private keys(x: number, z: number, radius: number): string[] {
    if (![x, z, radius].every(value => Number.isFinite(value) && Math.abs(value) <= GEOMETRY_COORDINATE_LIMIT) || radius < 0) {
      throw new RangeError('spatial coordinates/radius must be finite and bounded; radius must be nonnegative');
    }
    const minX = Math.floor((x - radius) / this.cellSize), maxX = Math.floor((x + radius) / this.cellSize);
    const minZ = Math.floor((z - radius) / this.cellSize), maxZ = Math.floor((z + radius) / this.cellSize);
    const count = (maxX - minX + 1) * (maxZ - minZ + 1);
    if (![minX, maxX, minZ, maxZ, count].every(Number.isSafeInteger) || count > this.maxCells) throw new RangeError('spatial operation cell budget exceeded');
    const keys: string[] = [];
    for (let col = minX; col <= maxX; col++) for (let row = minZ; row <= maxZ; row++) keys.push(`${col},${row}`);
    return keys;
  }
  /** Inserting an existing ID is an atomic replacement; items are shallow snapshots. */
  insert(item: T): void {
    if (typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 1024) throw new RangeError('item id must be a nonempty bounded string');
    const keys = this.keys(item.x, item.z, item.radius), old = this.entries.get(item.id);
    if (!old && this.entries.size >= this.maxItems) throw new RangeError('spatial item budget exceeded');
    if (this.references - (old?.keys.length ?? 0) + keys.length > this.maxReferences) throw new RangeError('spatial reference budget exceeded');
    this.remove(item.id);
    const snapshot = Object.freeze({ ...item });
    this.entries.set(item.id, { item: snapshot, keys });
    for (const key of keys) {
      let bucket = this.cells.get(key);
      if (!bucket) { bucket = new Map(); this.cells.set(key, bucket); }
      bucket.set(item.id, snapshot);
    }
    this.references += keys.length;
  }
  remove(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    for (const key of entry.keys) {
      const bucket = this.cells.get(key)!; bucket.delete(id);
      if (bucket.size === 0) this.cells.delete(key);
    }
    this.references -= entry.keys.length; this.entries.delete(id); return true;
  }
  query(x: number, z: number, radius: number): T[] {
    const found = new Map<string, T>();
    for (const key of this.keys(x, z, radius)) for (const [id, item] of this.cells.get(key) ?? []) found.set(id, item);
    return [...found.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  all(): readonly T[] { return [...this.entries.values()].map(entry => entry.item).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0); }
  clear(): void { this.cells.clear(); this.entries.clear(); this.references = 0; }
  get size(): number { return this.entries.size; }
}
