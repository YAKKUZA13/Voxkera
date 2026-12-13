import type { CharacterClip } from '@voxkera/engine-recipe';
import { characterClipTime, sampleCharacterClip, sampleCharacterTrackInto, type CharacterPartPose, type ReadonlyCharacterPartPose } from './character-animation.js';

export interface CharacterAnimationEvent {
  type: 'started' | 'marker' | 'completed' | 'interrupted';
  clip: string;
  id?: string;
  /** Unwrapped seconds since this play call; loop is zero-based. */
  time: number;
  loop: number;
}
const copyPose = (pose: readonly CharacterPartPose[]): CharacterPartPose[] => pose.map(p => ({
  part: p.part, rotation: [...p.rotation], translation: [...p.translation],
}));
const emptyEvents: readonly CharacterAnimationEvent[] = Object.freeze([]);
type PlaybackState = { clip: CharacterClip; elapsed: number; finished: boolean; trackIndices?: number[] };
type OwnedFrame = { pose: CharacterPartPose[]; events: CharacterAnimationEvent[] };
type BorrowedFrame = { readonly pose: readonly ReadonlyCharacterPartPose[]; readonly events: readonly CharacterAnimationEvent[] };

/** Deterministic player. Fade starts from the displayed pose, even when interrupted. */
export class CharacterAnimator {
  private clips: Map<string, CharacterClip>;
  private current?: PlaybackState;
  private pose: CharacterPartPose[];
  private borrowedPose = true;
  private fade?: { from: CharacterPartPose[]; elapsed: number; duration: number };
  private queued: CharacterAnimationEvent[] = [];
  constructor(clips: readonly CharacterClip[], private parts: readonly string[], private maxEvents = 1024) {
    this.clips = new Map(clips.map(clip => [clip.id, {
      ...clip, events: clip.events?.map(event => ({ ...event })),
      tracks: clip.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({
        ...key, rotation: [...key.rotation], translation: [...key.translation],
      })) })),
    }]));
    if (!Number.isInteger(maxEvents) || maxEvents < 1) throw new Error('maxEvents must be a positive integer');
    this.pose = this.rest();
  }
  private rest(): CharacterPartPose[] {
    return this.parts.map(part => ({ part, rotation: [0, 0, 0], translation: [0, 0, 0] }));
  }
  get playing(): string | undefined { return this.current?.clip.id; }
  play(id: string, options: { fadeSeconds?: number; restart?: boolean } = {}): void {
    const clip = this.clips.get(id), fade = options.fadeSeconds ?? 0;
    if (!clip) throw new Error(`Unknown character clip '${id}'`);
    if (!Number.isFinite(fade) || fade < 0 || fade > 10) throw new Error('fadeSeconds must be in [0,10]');
    if (options.restart === false && this.current?.clip.id === id) return;
    if (this.queued.length + 1 + Number(this.current && !this.current.finished) + (clip.events?.filter(event => event.time === 0).length ?? 0) > this.maxEvents) throw new Error('Animation event budget exceeded');
    this.interrupt();
    this.fade = fade ? { from: copyPose(this.pose), elapsed: 0, duration: fade } : undefined;
    this.current = { clip, elapsed: 0, finished: false };
    this.queued.push({ type: 'started', clip: id, time: 0, loop: 0 });
    for (const event of clip.events ?? []) if (event.time === 0) this.queued.push({ type: 'marker', clip: id, id: event.id, time: 0, loop: 0 });
  }
  private interrupt(): void {
    if (this.current && !this.current.finished) this.queued.push({
      type: 'interrupted', clip: this.current.clip.id, time: this.current.elapsed,
      loop: Math.floor(this.current.elapsed / this.current.clip.duration),
    });
  }
  stop(): void {
    if (this.queued.length + 1 > this.maxEvents) throw new Error('Animation event budget exceeded');
    this.interrupt(); this.current = undefined; this.fade = undefined; this.pose = this.rest(); this.borrowedPose = true;
  }
  /** Explicit preview seek: no action events are replayed. */
  seek(id: string, time: number): CharacterPartPose[] {
    const clip = this.clips.get(id);
    if (!clip) throw new Error(`Unknown character clip '${id}'`);
    const sampled = new Map(sampleCharacterClip(clip, time).map(p => [p.part, p]));
    this.pose = this.rest().map(part => sampled.get(part.part) ?? part);
    this.borrowedPose = false;
    this.current = { clip, elapsed: Math.max(0, clip.loop ? time : Math.min(time, clip.duration)), finished: !clip.loop && time >= clip.duration };
    this.fade = undefined; this.queued = [];
    return copyPose(this.pose);
  }
  advance(dt: number): OwnedFrame {
    return this.advanceFrame(dt, false);
  }
  /** Read the pose synchronously, before the next animator operation. */
  advanceBorrowed(dt: number): BorrowedFrame {
    return this.advanceFrame(dt, true);
  }
  private advanceFrame(dt: number, borrow: false): OwnedFrame;
  private advanceFrame(dt: number, borrow: true): BorrowedFrame;
  private advanceFrame(dt: number, borrow: boolean): BorrowedFrame {
    if (!Number.isFinite(dt) || dt < 0 || dt > 60) throw new Error('Animation dt must be in [0,60] seconds');
    if (borrow && (!this.current || !this.current.clip.events?.length)) {
      if (this.current) {
        const state = this.current;
        const { clip } = state;
        const end = state.elapsed + dt;
        const next = clip.loop ? end : clip.duration - end < 1e-10 ? clip.duration : end;
        const completes = !clip.loop && !state.finished && next >= clip.duration;
        if (completes && this.queued.length + 1 > this.maxEvents) throw new Error('Animation event budget exceeded');
        this.sampleBorrowed(state, next, dt);
        state.elapsed = next;
        if (completes) {
          this.queued.push({ type: 'completed', clip: clip.id, time: clip.duration, loop: 0 });
          state.finished = true;
        }
      }
      const events = this.queued.length ? this.queued : emptyEvents;
      if (events.length) this.queued = [];
      return { pose: this.pose, events };
    }
    const events: CharacterAnimationEvent[] = [], state = this.current;
    if (state) {
      const epsilon = 1e-10;
      const clip = state.clip;
      let end = clip.loop ? state.elapsed + dt : Math.min(state.elapsed + dt, clip.duration);
      if (!clip.loop && clip.duration - end < epsilon) end = clip.duration;
      // Preflight deliveries before enumerating loops: never hang or silently drop markers.
      const spans = (clip.events ?? []).map(event => {
        const start = clip.loop ? Math.max(0, Math.floor((state.elapsed - event.time + epsilon) / clip.duration) + 1) : 0;
        const last = clip.loop ? Math.floor((end - event.time + epsilon) / clip.duration) : 0;
        const count = clip.loop ? Math.max(0, last - start + 1) : Number(event.time > state.elapsed + epsilon && event.time <= end + epsilon);
        return { event, start, count };
      });
      const completes = !clip.loop && !state.finished && end >= clip.duration;
      if (spans.reduce((n, span) => n + span.count, this.queued.length + Number(completes)) > this.maxEvents) throw new Error('Animation event budget exceeded');
      for (const span of spans) for (let i = 0; i < span.count; i++) {
        const loop = span.start + i;
        events.push({ type: 'marker', clip: clip.id, id: span.event.id, time: loop * clip.duration + span.event.time, loop });
      }
      events.sort((a, b) => a.time - b.time);
      if (completes) events.push({ type: 'completed', clip: clip.id, time: clip.duration, loop: 0 });
      if (borrow) this.sampleBorrowed(state, end, dt);
      else {
        const sampled = new Map(sampleCharacterClip(clip, end).map(p => [p.part, p]));
        this.pose = this.rest().map(part => sampled.get(part.part) ?? part);
        this.borrowedPose = false;
        if (this.fade) {
          this.fade.elapsed += dt;
          const mix = Math.min(1, this.fade.elapsed / this.fade.duration);
          this.pose = this.pose.map((target, index) => {
            const from = this.fade!.from[index]!;
            const blend = (a: number[], b: number[]) => a.map((v, axis) => v + (b[axis]! - v) * mix) as [number, number, number];
            return { part: target.part, rotation: blend(from.rotation, target.rotation), translation: blend(from.translation, target.translation) };
          });
          if (mix === 1) this.fade = undefined;
        }
      }
      state.elapsed = end; state.finished ||= completes;
    }
    const delivered = [...this.queued, ...events]; this.queued = [];
    return { pose: borrow ? this.pose : copyPose(this.pose), events: delivered };
  }
  private sampleBorrowed(state: PlaybackState, elapsed: number, dt: number): void {
    const { clip } = state;
    const time = characterClipTime(clip, elapsed);
    if (!state.trackIndices) {
      const byPart = new Map(clip.tracks.map((track, index) => {
        if (!track.keys.length) throw new Error('Cannot sample an empty track; validate the character recipe first');
        return [track.part, index];
      }));
      state.trackIndices = this.parts.map(part => byPart.get(part) ?? -1);
    }
    if (!this.borrowedPose) {
      this.pose = this.rest();
      this.borrowedPose = true;
    }
    for (let index = 0; index < this.pose.length; index++) {
      const track = clip.tracks[state.trackIndices[index]!];
      const target = this.pose[index]!;
      if (track) sampleCharacterTrackInto(track, time, target);
      else {
        target.rotation.fill(0);
        target.translation.fill(0);
      }
    }
    this.blendFade(dt);
  }
  private blendFade(dt: number): void {
    const fade = this.fade;
    if (!fade) return;
    fade.elapsed += dt;
    const mix = Math.min(1, fade.elapsed / fade.duration);
    for (let index = 0; index < this.pose.length; index++) {
      const target = this.pose[index]!, from = fade.from[index]!;
      for (let axis = 0; axis < 3; axis++) {
        target.rotation[axis] = from.rotation[axis]! + (target.rotation[axis]! - from.rotation[axis]!) * mix;
        target.translation[axis] = from.translation[axis]! + (target.translation[axis]! - from.translation[axis]!) * mix;
      }
    }
    if (mix === 1) this.fade = undefined;
  }
}
