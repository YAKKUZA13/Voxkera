// Logical map shared by the playable example and the Studio review camera.
export const grid = { cols: 19, rows: 15, cellSize: 1 };
export const relay = { x: 0, z: -5 };
export const sentries = [{ x: -7, z: -3 }, { x: 7, z: -3 }];
export const cellLocations = [{ x: -6, z: 4 }, { x: 0, z: 5 }, { x: 6, z: 4 }];
export const barriers = [-3, 3];
export function blocked(col: number, row: number) {
  const x = col - 9, z = row - 7;
  return Math.abs(z) <= 2 && barriers.some(center => Math.abs(x - center) <= 1);
}
