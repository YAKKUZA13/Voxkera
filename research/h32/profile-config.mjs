export const profileCases = [
  { terrain: 'sparse', side: 16, batch: 1 },
  { terrain: 'solid', side: 32, batch: 4 },
  { terrain: 'mixed', side: 32, batch: 4 },
  { terrain: 'checkerboard', side: 32, batch: 1 },
  { terrain: 'mixed', side: 64, batch: 1 },
];

export function fixtureId({ terrain, side, batch }) {
  return `${terrain}-${side}-${batch}`;
}
