import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FixedMovementKeys, FixedRelayFrames, fixedSeconds, interpolateRelayPose, maxCatchUpSteps,
  type RelayIntent } from '../examples/asset-game/src/fixed-timestep.js';
import { RelayGame, cellLocations, relay } from '../examples/asset-game/src/game-state.js';

const idle = () => ({ x: 0, z: 0 });
const ignore = () => {};
const intentOrder = (position: { x: number; z: number }): RelayIntent => ({ kind: 'order', ...position });
const intentInteract: RelayIntent = { kind: 'interact' };
const intents: [number, RelayIntent][] = [
  [.58, intentOrder({ x: 3, z: 0 })], [.62, intentOrder(cellLocations[0])],
  [5, intentInteract], [5.06, intentOrder(relay)], [9.13, intentInteract],
  [9.2, intentOrder(cellLocations[1])], [12.26, intentInteract],
  [12.3, intentOrder(relay)], [15.4, intentInteract],
  [15.47, intentOrder(cellLocations[2])], [19.55, intentInteract],
  [19.59, intentOrder(relay)], [23.68, intentInteract],
];
const transitions: [number, string, boolean][] = [
  [.002, 'east', true], [.17, 'east', false], [.21, 'south', true], [.28, 'south', false],
  [.419, 'east', true], [.422, 'east', false],
];

function replay(frameTimes: number[]) {
  const game = new RelayGame(), simulation = new FixedRelayFrames(game), keys = new FixedMovementKeys();
  const ticks: unknown[] = [], actions: unknown[] = [];
  let nextIntent = 0, nextTransition = 0;
  for (const time of frameTimes) {
    while ((intents[nextIntent]?.[0] ?? Infinity) <= time) {
      const [at, intent] = intents[nextIntent++];
      simulation.queue(intent, at);
    }
    while ((transitions[nextTransition]?.[0] ?? Infinity) <= time) {
      const [at, code, down] = transitions[nextTransition++];
      keys.set(code, down, at);
    }
    const frame = simulation.advance(time, (_, at) => {
      const active = keys.sample(at);
      return { x: Number(active('east')), z: Number(active('south')) };
    }, ({ accepted, interaction }) => actions.push([simulation.tick, accepted, interaction ?? 'order']),
    ({ tick, dt, moving }) => ticks.push([tick, dt, { ...game.position }, game.carrying, [...game.delivered], moving]));
    assert.ok(frame.steps <= maxCatchUpSteps && frame.droppedTicks === 0);
    assert.ok(frame.alpha >= 0 && frame.alpha < 1);
    const pose = interpolateRelayPose(frame);
    for (const axis of ['x', 'z'] as const) {
      assert.ok(pose[axis] >= Math.min(frame.previous[axis], frame.current[axis]) - 1e-12
        && pose[axis] <= Math.max(frame.previous[axis], frame.current[axis]) + 1e-12);
    }
    assert.equal(frame.tick, ticks.length);
  }
  assert.equal(game.won, true);
  assert.deepEqual([...game.delivered], [0, 1, 2]);
  assert.equal(ticks.length, 24 * 60);
  assert.ok(actions.some(result => (result as unknown[])[1] === false));
  return { ticks, actions };
}

const rates = [30, 60, 120];
const frameTimes = (rate: number) => Array.from({ length: 24 * rate + 1 }, (_, i) => i / rate);
const expected = replay(frameTimes(60));
for (const rate of rates) assert.deepEqual(replay(frameTimes(rate)), expected);
const jitter = [8, 24, 13, 28, 12, 17];
const irregular = [0];
for (let i = 0; irregular.at(-1)! < 24; i++) irregular.push(Math.min(24, irregular.at(-1)! + jitter[i % jitter.length] / 1000));
assert.deepEqual(replay(irregular), expected);

const game = new RelayGame(), capped = new FixedRelayFrames(game), keys = new FixedMovementKeys();
capped.advance(0, idle, ignore, ignore);
capped.queue(intentOrder({ x: 3, z: 0 }), .505);
keys.set('east', true, .505);
keys.set('east', false, .508);
const activeSteps: number[] = [], applied: number[] = [];
const stall = capped.advance(.51, (tick, at) => {
  const active = keys.sample(at)('east');
  if (active) activeSteps.push(tick);
  return { x: Number(active), z: 0 };
}, () => applied.push(capped.tick), ignore);
assert.equal(stall.steps, 4);
assert.equal(stall.droppedTicks, 26);
assert.ok(Math.abs(stall.alpha - .6) < 1e-12);
assert.equal(activeSteps.length, 0);
assert.equal(applied.length, 0);
capped.advance(.520, (tick, at) => {
  const active = keys.sample(at)('east');
  if (active) activeSteps.push(tick);
  return { x: Number(active), z: 0 };
}, () => applied.push(capped.tick), ignore);
assert.deepEqual(activeSteps, [5]);
assert.deepEqual(applied, [5]);
assert.ok(Math.abs(game.position.x - 5.5 * fixedSeconds) < 1e-12);
assert.equal(capped.advance(.53, idle, ignore, ignore).steps, 0, 'Discarded time must not accumulate debt');
capped.resetClock();
assert.equal(capped.advance(10, idle, ignore, ignore).steps, 0, 'Context restoration must not simulate time spent suspended');

const cellGame = new RelayGame();
cellGame.position = { ...cellLocations[0] };
const actions = new FixedRelayFrames(cellGame), outcomes: unknown[] = [];
actions.advance(0, idle, ignore, ignore);
actions.queue(intentInteract, .002);
actions.queue(intentInteract, .003);
actions.advance(fixedSeconds, idle, result => outcomes.push(result.interaction), ignore);
assert.deepEqual(outcomes, ['pickup', 'none']);
assert.equal(cellGame.carrying, 0);
for (let i = 0; i < 17; i++) actions.queue(intentInteract, .02);
let calls = 0;
actions.advance(2 * fixedSeconds, idle, () => calls++, ignore);
assert.equal(calls, 16);
actions.advance(3 * fixedSeconds, idle, () => calls++, ignore);
assert.equal(calls, 17);
const wrapped = interpolateRelayPose({
  previous: { x: 0, z: 0, yaw: Math.PI - .1 }, current: { x: 1, z: 1, yaw: -Math.PI + .1 }, alpha: .5,
  steps: 1, tick: 1, droppedTicks: 0,
});
assert.ok(Math.abs(wrapped.yaw - Math.PI) < 1e-12);
assert.throws(() => actions.advance(-1, idle, ignore, ignore));

const sha256 = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
const proof = { renderRates: rates, jitter, executedTicks: expected.ticks.length, deliveries: 3, actions: expected.actions,
  sha256, stall: { elapsedMs: 510, steps: stall.steps, droppedTicks: stall.droppedTicks, tapConsumedAtTick: activeSteps[0] } };
if (process.argv.includes('--json')) console.log(JSON.stringify(proof));
else console.log(`PASS Relay timestep: ${proof.executedTicks} identical ticks at 30/60/120 Hz and irregular frames, 3 deliveries, bounded stall and preserved actions (${sha256})`);
