import { makeWorld } from '../../examples/terrain/src/world.ts';
import { scenarios, workload } from '../h24/cases.mjs';
import { fixedCases } from '../h23/fixtures.mjs';

export const fixtureContract = 'h32-voxel-batch/v1';
export const seed = 417;

export function createFixture(config) {
  const { terrain, side, batch, seed: fixtureSeed = seed } = config;
  const world = makeWorld(side, terrain, fixtureSeed, batch, { columns: Math.min(8, batch), trackPlanes: true });
  if (world.ids.length !== batch) throw new Error('Incomplete terrain batch');
  return world;
}

export function snapshot(world, ids = world.ids) {
  return ids.map(id => ({
    id,
    epoch: world.epoch,
    revision: world.versions[id],
    dependencies: world.meshVersion(id),
    input: world.prepare(id),
    occupancy: world.occupancy(id),
  }));
}

export function editFixture(id, regionSide) {
  const scenario = scenarios.find(entry => entry.id === id);
  if (!scenario) throw new RangeError(`Unknown H24 replay ${id}`);
  const { fixture, side, count } = scenario;
  const world = makeWorld(side, fixture, seed, count, { trackPlanes: true, regionSide });
  const initial = snapshot(world);
  const generations = [];
  for (const { points, material } of workload(scenario).commands) {
    const previousEpoch = world.epoch;
    const { dirty } = material === undefined ? world.brush(points) : world.paint(points, material);
    generations.push({
      dirty: snapshot(world, dirty).map(packet => ({ ...packet, planes: world.dirtyPlanes(packet.id, previousEpoch) })),
      all: snapshot(world),
    });
  }
  return { initial, generations, world };
}

export function semanticFixtures() {
  return fixedCases().filter(({ name }) => name !== 'large-origin');
}

export function capacityFixtures(required) {
  if (!Number.isSafeInteger(required) || required < 0) throw new RangeError('Invalid required output count');
  return [
    { capacity: 0, fits: required === 0 },
    { capacity: Math.max(0, required - 1), fits: required === 0 },
    { capacity: required, fits: true },
    { capacity: required + 1, fits: true },
  ];
}
