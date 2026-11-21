export interface DynamicNavigationGridOptions { maxCells?: number; maxOwners?: number; maxReferences?: number }

/** Cell occupancy with independent owners. Replacing/removing one owner cannot clear another. */
export class DynamicNavigationGrid {
  private readonly counts: Uint32Array;
  private readonly owners = new Map<string, readonly number[]>();
  private references = 0;
  private readonly maxOwners: number;
  private readonly maxReferences: number;
  readonly cellCount: number;
  constructor(readonly cols: number, readonly rows: number, options: DynamicNavigationGridOptions = {}) {
    const bounded = (value: number, ceiling: number, name: string) => {
      if (!Number.isSafeInteger(value) || value < 1 || value > ceiling) throw new RangeError(`${name} out of range`);
      return value;
    };
    const maxCells = bounded(options.maxCells ?? 1000000, 10000000, 'maxCells');
    this.maxOwners = bounded(options.maxOwners ?? 16384, 1000000, 'maxOwners');
    this.maxReferences = bounded(options.maxReferences ?? 16000000, 100000000, 'maxReferences');
    bounded(cols, maxCells, 'cols'); bounded(rows, maxCells, 'rows');
    this.cellCount = bounded(cols * rows, maxCells, 'cell count');
    this.counts = new Uint32Array(this.cellCount);
  }
  /** Validates the full replacement before changing the existing occupancy. */
  setBlockedCells(owner: string, cells: Iterable<number>): void {
    if (typeof owner !== 'string' || !owner || owner.length > 1024) throw new RangeError('owner must be a bounded nonempty string');
    const unique = new Set<number>();
    let work = 0;
    for (const cell of cells) {
      if (++work > this.maxReferences) throw new RangeError('occupancy input budget exceeded');
      if (!Number.isInteger(cell) || cell < 0 || cell >= this.cellCount) throw new RangeError('cell index out of range');
      unique.add(cell);
    }
    const old = this.owners.get(owner);
    if (!old && unique.size && this.owners.size >= this.maxOwners) throw new RangeError('occupancy owner budget exceeded');
    if (this.references - (old?.length ?? 0) + unique.size > this.maxReferences) throw new RangeError('occupancy reference budget exceeded');
    this.removeOwner(owner);
    if (!unique.size) return;
    const indices = [...unique].sort((a, b) => a - b);
    this.owners.set(owner, indices); this.references += indices.length;
    for (const index of indices) this.counts[index]++;
  }
  removeOwner(owner: string): boolean {
    const old = this.owners.get(owner);
    if (!old) return false;
    for (const index of old) this.counts[index]--;
    this.references -= old.length; this.owners.delete(owner); return true;
  }
  isBlocked(col: number, row: number): boolean {
    return !Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col >= this.cols || row >= this.rows
      || this.counts[row * this.cols + col] !== 0;
  }
  /** A detached 0/1 mask, safe for consumers to mutate. */
  snapshot(): Uint8Array { return Uint8Array.from(this.counts, count => Number(count > 0)); }
  clear(): void { this.owners.clear(); this.counts.fill(0); this.references = 0; }
  get ownerCount(): number { return this.owners.size; }
}
