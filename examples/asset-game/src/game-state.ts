import { GridNavigator } from '@voxkera/engine-terrain';
export const grid = { cols: 19, rows: 15, cellSize: 1 };
export const relay = { x: 0, z: -5 };
export const cellLocations = [{ x: -6, z: 4 }, { x: 0, z: 5 }, { x: 6, z: 4 }];
export const blocked = (col: number, row: number) => { const x = col - 9, z = row - 7; return Math.abs(z) <= 2 && (Math.abs(x - 3) <= 1 || Math.abs(x + 3) <= 1); };
export function traversable(x: number, z: number) { return Number.isFinite(x) && Number.isFinite(z) && Math.abs(x) <= 8.8 && Math.abs(z) <= 6.8 && !blocked(Math.floor(x + 9.5), Math.floor(z + 7.5)); }
export class RelayGame {
  position = { ...relay }; delivered = new Set<number>(); carrying: number | null = null;
  private navigator = new GridNavigator(grid, blocked);
  private goal: { col: number; row: number } | undefined;
  get won() { return this.delivered.size === cellLocations.length; }
  order(x: number, z: number) { if (!traversable(x, z) || this.won) return false; this.goal = { col: Math.floor(x + 9.5), row: Math.floor(z + 7.5) }; return true; }
  step(dt: number, dx = 0, dz = 0) {
    if (!Number.isFinite(dt) || dt < 0 || dt > .1 || !Number.isFinite(dx) || !Number.isFinite(dz)) throw new Error('Invalid game step');
    if (this.won) return;
    const speed = 5.5, magnitude = Math.hypot(dx, dz);
    if (magnitude > 0) {
      this.goal = undefined; this.navigator.clear();
      const x = this.position.x + dx / magnitude * speed * dt, z = this.position.z + dz / magnitude * speed * dt;
      const free = (x: number, z: number) => [-.35, .35].every(a => [-.35, .35].every(b => traversable(x + a, z + b)));
      if (free(x, this.position.z)) this.position.x = x; if (free(this.position.x, z)) this.position.z = z;
    } else if (this.goal) { if (this.navigator.move('courier', this.position, this.goal, dt * speed) !== 'moving') this.goal = undefined; }
  }
  interact(): 'pickup' | 'deliver' | 'complete' | 'none' {
    if (this.won) return 'none';
    if (this.carrying !== null) { if (Math.hypot(this.position.x - relay.x, this.position.z - relay.z) > 1.3) return 'none'; this.delivered.add(this.carrying); this.carrying = null; return this.won ? 'complete' : 'deliver'; }
    const index = cellLocations.findIndex((p, i) => !this.delivered.has(i) && Math.hypot(this.position.x - p.x, this.position.z - p.z) < 1.3);
    if (index < 0) return 'none'; this.carrying = index; return 'pickup';
  }
}
