export type Raw = {
  integers: Int32Array<SharedArrayBuffer>;
  floats: Float64Array<SharedArrayBuffer>;
  rows: number;
  links: number;
  numbers: number;
  capacity: number;
};

export function inspectRaw(rows: unknown, links: unknown, numbers: unknown, capacity: number): Raw;
