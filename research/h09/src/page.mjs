import { makeBackend } from './backends.mjs';
import { CELLS, HEIGHT, WIDTH, STRIDE, HASH_START, hashCell, fillLane } from './kernel.js';

const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d', { alpha: false });
const image = ctx.createImageData(WIDTH, HEIGHT);
const wait = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
const rAF = () => new Promise(resolve => requestAnimationFrame(resolve));
let backend;
let slots;
let front;
let pressed = false;

function equalHashes(actual, expected) {
  if (actual[0] !== expected[0] || actual[1] !== expected[1]) throw new Error('Torn or corrupted snapshot');
}

function draw(frame) {
  const hashes = [HASH_START, HASH_START];
  const pixels = image.data;
  for (let index = 0; index < CELLS; index++) {
    const value = frame.data[index];
    const lane = index < STRIDE ? 0 : 1;
    hashes[lane] = hashCell(hashes[lane], value);
    const pixel = index * 4;
    pixels[pixel] = 18 + (value & 31);
    pixels[pixel + 1] = 24 + ((value >>> 8) & 127);
    pixels[pixel + 2] = 46 + ((value >>> 16) & 191);
    pixels[pixel + 3] = 255;
  }
  equalHashes(hashes, frame.hashes);
  ctx.putImageData(image, 0, 0);
  ctx.fillStyle = pressed ? '#e5f5ff' : '#f49943';
  ctx.fillRect(1, 1, 4, 4);
}

function reset() {
  slots = [0, 1].map(() => ({ data: new Float64Array(CELLS), version: 0, hashes: [] }));
  front = 0;
  pressed = false;
  slots[0].hashes = [0, 1].map(lane => fillLane(slots[0].data, lane, 0, 0));
  draw(slots[0]);
}

async function prepare(mode, iterations) {
  if (!crossOriginIsolated) throw new Error('H09 requires cross-origin isolation');
  reset();
  if (mode === 'idle') return {};
  backend = await makeBackend(mode);
  if (backend.unsupported) return { unsupported: backend.unsupported };
  const gate = [];
  for (const [index, version] of [5, 6, 9, 17].entries()) {
    const slot = index % 2;
    const target = slots[slot].data;
    const steps = index === 1 ? 31 : iterations;
    const hashes = await backend.step(slot, version, steps, target);
    draw({ data: target, hashes });
    gate.push({ version, iterations: steps, hashes, cells: [0, 31, 1024, 2047].map(index => target[index]) });
  }
  let rejectsTorn = false;
  const frame = slots[1];
  frame.data[0] ^= 1;
  try {
    draw({ data: frame.data, hashes: gate.at(-1).hashes });
  } catch (error) {
    if (error.message !== 'Torn or corrupted snapshot') throw error;
    rejectsTorn = true;
  }
  if (!rejectsTorn) throw new Error('The publication gate accepted a mixed buffer');
  for (let index = 0; index < 8; index++) {
    const slot = index % 2;
    await backend.step(slot, index + 20, iterations, slots[slot].data);
  }
  reset();
  return { gate, rejectsTorn, gpu: backend.info ?? null };
}

function calibrate(iterations) {
  const data = new Float64Array(CELLS);
  for (let i = 0; i < 10; i++) {
    fillLane(data, 0, i, 1024);
    fillLane(data, 1, i, 1024);
  }
  return iterations.map(steps => {
    const durations = [];
    for (let repeat = 0; repeat < 9; repeat++) {
      const start = performance.now();
      fillLane(data, 0, repeat, steps);
      fillLane(data, 1, repeat, steps);
      durations.push(performance.now() - start);
    }
    return { steps, durations };
  });
}

async function measure({ epoch, hz, iterations, durationMs }) {
  const start = epoch - performance.timeOrigin;
  const stop = start + durationMs;
  const relative = () => performance.now() - start;
  const period = 1000 / hz;
  const planned = Math.round(durationMs * hz / 1000);
  const frames = [];
  const ticks = [];
  const longTasks = [];
  const eventTiming = [];
  const inputs = [];
  let drawnInputs = 0;
  const observers = [];
  const capture = (type, options, take) => {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
    const observer = new PerformanceObserver(list => list.getEntries().forEach(take));
    observer.observe({ type, ...options });
    observers.push([observer, take]);
  };
  capture('longtask', {}, entry => {
    if (entry.startTime < stop && entry.startTime + entry.duration > start) {
      longTasks.push([entry.startTime - start, entry.duration]);
    }
  });
  capture('event', { durationThreshold: 16 }, entry => {
    if (entry.startTime >= start - 2 && entry.startTime < stop && entry.interactionId && ['pointerdown', 'click'].includes(entry.name)) {
      eventTiming.push([entry.interactionId, entry.name, entry.startTime - start,
        entry.processingStart - entry.startTime, entry.duration]);
    }
  });
  function input(event) {
    if (!event.isTrusted || event.timeStamp < start - 2 || event.timeStamp >= stop) return;
    inputs.push([event.timeStamp - start, relative(), null]);
    pressed = !pressed;
  }
  canvas.addEventListener('pointerdown', input);
  let frameHandle;
  const drawing = new Promise((resolve, reject) => {
    function frame(stamp) {
      try {
        const visible = slots[front];
        draw(visible);
        const drawn = relative();
        if (stamp >= start && stamp <= stop) frames.push([stamp - start, drawn, visible.version]);
        while (drawnInputs < inputs.length) inputs[drawnInputs++][2] = drawn;
        if (stamp > stop + 75) resolve();
        else frameHandle = requestAnimationFrame(frame);
      } catch (error) {
        reject(error);
      }
    }
    frameHandle = requestAnimationFrame(frame);
  });
  async function simulate() {
    if (!hz) return;
    let version = 1;
    while (version <= planned) {
      const at = (version - 0.5) * period;
      await wait(at - relative());
      const began = relative();
      if (began >= durationMs) break;
      // Coalesce overdue deadlines. The front slot stays immutable while both shards write the back slot.
      version = Math.min(planned, Math.max(version, Math.floor(began / period + 0.5)));
      const slot = 1 - front;
      slots[slot].hashes = await backend.step(slot, version, iterations, slots[slot].data);
      slots[slot].version = version;
      front = slot;
      ticks.push([version, began, relative(), ...slots[slot].hashes]);
      version++;
    }
  }
  try {
    await Promise.all([drawing, simulate()]);
    for (const [observer, take] of observers) observer.takeRecords().forEach(take);
    return { frames, ticks, inputs, eventTiming, longTasks, planned,
      supported: PerformanceObserver.supportedEntryTypes.filter(type => ['longtask', 'event'].includes(type)) };
  } finally {
    cancelAnimationFrame(frameHandle);
    for (const [observer] of observers) observer.disconnect();
    canvas.removeEventListener('pointerdown', input);
    backend?.close?.();
  }
}

reset();
Object.assign(globalThis, { h09: { prepare, calibrate, measure, rAF } });
