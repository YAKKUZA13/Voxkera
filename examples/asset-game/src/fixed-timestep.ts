import { RelayGame } from './game-state.js';

const hz = 60;
export const fixedSeconds = 1 / hz;
export const maxCatchUpSteps = 4;

export type RelayIntent = { kind: 'order'; x: number; z: number } | { kind: 'interact' };
export type RelayInteraction = ReturnType<RelayGame['interact']>;
type Direction = { x: number; z: number };
type Pose = Direction & { yaw: number };
type Step = { tick: number; at: number; dt: number; moving: boolean };
type Action = { intent: RelayIntent; accepted: boolean; previousCargo: number | null; interaction?: RelayInteraction };
const maxActionsPerStep = 16;

export class FixedRelayFrames {
  private lastFrameAt: number | undefined;
  private fraction = 0;
  private nextTick = 0;
  private intents: { intent: RelayIntent; at: number }[] = [];
  private previous: Pose;
  private current: Pose;

  constructor(readonly game: RelayGame) {
    this.previous = this.current = { ...game.position, yaw: 0 };
  }

  get tick() { return this.nextTick; }

  queue(intent: RelayIntent, at: number) { this.intents.push({ intent, at }); }

  resetClock() { this.lastFrameAt = undefined; }

  advance(now: number, direction: (tick: number, at: number) => Direction,
    action: (result: Action) => void, simulated: (step: Step) => void) {
    const elapsed = this.lastFrameAt === undefined ? 0 : now - this.lastFrameAt;
    const available = elapsed * hz + this.fraction;
    const whole = Math.floor(available + 1e-9);
    if (!Number.isFinite(now) || !Number.isSafeInteger(whole) || elapsed < 0) throw new RangeError('Invalid frame duration');
    this.lastFrameAt = now;
    this.fraction = Math.max(0, available - whole);
    const steps = Math.min(maxCatchUpSteps, whole);
    for (let i = 0; i < steps; i++) {
      const tick = ++this.nextTick;
      // Discard the oldest whole ticks. Retained ticks still have a wall-clock boundary.
      const at = now - (steps - i - 1 + this.fraction) * fixedSeconds;
      const movement = direction(tick, at);
      for (let consumed = 0; consumed < maxActionsPerStep && (this.intents[0]?.at ?? Infinity) <= at + 1e-9; consumed++) {
        const { intent } = this.intents.shift()!;
        const previousCargo = this.game.carrying;
        if (intent.kind === 'order') {
          action({ intent, previousCargo, accepted: this.game.order(intent.x, intent.z) });
        } else {
          const interaction = this.game.interact();
          action({ intent, previousCargo, accepted: interaction !== 'none', interaction });
        }
      }
      this.previous = this.current;
      this.game.step(fixedSeconds, movement.x, movement.z);
      const { x, z } = this.game.position;
      const dx = x - this.previous.x, dz = z - this.previous.z;
      const moving = Math.hypot(dx, dz) > .0001;
      this.current = { x, z, yaw: moving ? Math.atan2(dx, dz) : this.previous.yaw };
      simulated({ tick, at, dt: fixedSeconds, moving });
    }
    return { previous: this.previous, current: this.current, alpha: this.fraction, tick: this.nextTick,
      steps, droppedTicks: whole - steps };
  }
}

export class FixedMovementKeys {
  private readonly held = new Set<string>();
  private readonly changes: { code: string; down: boolean; at: number }[] = [];

  set(code: string, down: boolean, at: number) { this.changes.push({ code, down, at }); }

  sample(at: number) {
    const pressed = new Set<string>();
    while ((this.changes[0]?.at ?? Infinity) <= at + 1e-9) {
      const { code, down } = this.changes.shift()!;
      if (down) { this.held.add(code); pressed.add(code); }
      else this.held.delete(code);
    }
    return (code: string) => this.held.has(code) || pressed.has(code);
  }

  clear() { this.changes.length = 0; this.held.clear(); }
}

export function interpolateRelayPose({ previous, current, alpha }: ReturnType<FixedRelayFrames['advance']>): Pose {
  const delta = current.yaw - previous.yaw;
  return {
    x: previous.x + (current.x - previous.x) * alpha,
    z: previous.z + (current.z - previous.z) * alpha,
    yaw: previous.yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * alpha,
  };
}
