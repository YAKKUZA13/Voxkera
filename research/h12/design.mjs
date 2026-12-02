import { layouts, modes, shuffle } from './src/fixture.mjs';

export const sizes = [1024, 8192];
export const repeats = 7;

export function plan(smoke) {
  const sizeGrid = smoke ? [72] : sizes;
  const layoutGrid = smoke ? ['hotspot'] : layouts;
  const queryCount = smoke ? 10 : 48;
  const singleCount = smoke ? 3 : 16;
  const gates = modes.map(mode => ({ mode, lanes: 4, size: 7, layout: 'gate', seed: 1, queryCount: 6, singleCount: 3, correctnessGate: true }));
  const cases = layoutGrid.flatMap(layout => sizeGrid.flatMap(size => modes.map(mode => ({ mode, lanes: 4, size, layout, queryCount, singleCount }))));
  const measured = Array.from({ length: smoke ? 1 : repeats }, (_, repeat) => shuffle(cases, 31013 + repeat * 977)
    .map(row => ({ ...row, repeat, seed: 141 + repeat * 193 })));
  const memory = (smoke ? ['arv-shared'] : modes).flatMap(mode => layoutGrid.map(layout => ({
    mode, lanes: 4, size: sizeGrid.at(-1), layout, queryCount, singleCount, seed: 141, memoryProbe: true,
  })));
  return { gates, measured, memory };
}
