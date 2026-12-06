export const variants = ['unit-ts', 'greedy-ts', 'greedy-wasm-scalar', 'gpu-resident', 'gpu-readback-expanded'];
const mixed = (side, batch) => ({ id: `mixed-${side}-${batch}`, terrain: 'mixed', side, batch });

export const mainScenarios = [
  mixed(16, 1), mixed(16, 4), mixed(16, 16),
  mixed(32, 1), mixed(32, 4), mixed(32, 16), mixed(32, 64),
  mixed(64, 1), mixed(64, 4), mixed(64, 16),
  { id: 'sparse-32-16', terrain: 'sparse', side: 32, batch: 16 },
  { id: 'solid-32-16', terrain: 'solid', side: 32, batch: 16 },
  { id: 'checkerboard-32-4', terrain: 'checkerboard', side: 32, batch: 4 },
  { id: 'h24-seam-brick8', edit: 'seam-8', regionSide: 8, side: 8 },
  { id: 'h24-coalesced-full-chunks', edit: 'coalesced-4', side: 32 },
  { ...mixed(32, 4), id: 'mixed-32-4-render-load', draws: 4 },
];

export function readbackExcluded({ side, batch }) {
  return (side === 64 && batch === 16) || batch === 64;
}

export const sizes = [16, 32, 64];
export const batches = [1, 4, 16, 64];
