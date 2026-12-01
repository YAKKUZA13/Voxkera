import { expected, fill, makeNested, pack } from './payload.js';
import { publish, stamp } from './protocol.js';

let mode;
let driver;
let fixture;
let sequence = 0;

async function open(backend, maxBytes) {
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('Expected cross-origin isolation');
  mode = backend;
  const started = performance.now();
  if (mode === 'F') await import('../runtime/heap.js');
  const { makeDriver } = mode === 'F' ? await import('./arv.js') : await import('./native.js');
  const imported = performance.now();
  driver = await makeDriver(mode, maxBytes / 4);
  return { importMs: imported - started, readyMs: performance.now() - imported };
}

function prepare({ origin, bytes }) {
  const started = performance.now();
  const words = bytes / 4;
  if (!Number.isInteger(words) || words < 16 || (driver.slot && words > driver.slot.payload.length)) {
    throw new Error('Invalid H04 fixture size');
  }
  const nested = origin === 'nested';
  const target = driver.slot
    ? driver.slot.payload.subarray(0, words)
    : nested && mode === 'C' ? null : new Uint32Array(words);
  const source = nested ? makeNested(words) : origin === 'staged' && driver.slot ? new Uint32Array(words) : target;
  if (!nested) fill(source);
  fixture = {
    words, origin, source, target,
    probe: nested ? null : expected(words, 'probe'),
    scan: expected(words, 'scan'),
  };
  return performance.now() - started;
}

async function trial(read, proof) {
  const { words, origin, source, target } = fixture;
  const nested = origin === 'nested';
  const id = ++sequence;
  const expectedDigest = fixture[read](id);
  const started = performance.now();
  if (nested) {
    source.blocks[0].values[0] = id;
    if (target) pack(source, target);
  } else {
    source[0] = id;
    if (source !== target) target.set(source);
  }
  if (driver.slot) publish(driver.slot, id);
  const sent = performance.now();
  const request = { sequence: id, words, read, proof: proof && mode === 'C' };
  if (!driver.slot) request.payload = target ?? source;
  const result = await driver.send(request);
  const { reply, arrival, postMs, detachedOut, detachedBack } = result;
  if (reply.sequence !== id || reply.words !== words || reply.digest.length !== 2 ||
      reply.digest[0] !== expectedDigest[0] || reply.digest[1] !== expectedDigest[1]) {
    throw new Error(`Invalid sequence, length or checksum for message ${id}`);
  }
  if (driver.slot && Atomics.load(driver.slot.control, 1) !== id) {
    throw new Error('Shared consumer did not acknowledge the publication');
  }
  if (mode === 'C' && proof && (nested ? source.blocks[0].values[0] : source[0]) !== id) {
    throw new Error('Clone mutation reached its sender');
  }
  if (mode === 'D') {
    const restored = result.payload;
    if (!detachedOut || !detachedBack || !(restored instanceof Uint32Array) ||
        restored.length !== words || restored[0] !== id || restored.buffer === target.buffer) {
      throw new Error('Transfer ownership was not restored');
    }
    fixture.target = restored;
    if (!nested) fixture.source = restored;
  }
  const delivery = reply.received - stamp(sent);
  const ack = stamp(arrival) - reply.completed;
  if (delivery < -0.02 || ack < -0.02 || reply.completed < reply.received || reply.readMs < 0 || arrival < sent) {
    throw new Error('Inconsistent browser clocks');
  }
  return {
    digest: reply.digest,
    detachedOut,
    detachedBack,
    timing: [
      arrival - started, sent - started, arrival - sent, postMs, Math.max(delivery, 0),
      reply.completed - reply.received, reply.readMs, Math.max(ack, 0),
    ],
  };
}

async function measure(read, requests, proof = false) {
  const firstSequence = sequence + 1;
  const timings = [];
  let digest = 0x811c9dc5;
  let detachments = 0;
  for (let i = 0; i < requests; i++) {
    const result = await trial(read, proof);
    timings.push(result.timing);
    digest = Math.imul(digest ^ result.digest[0], 0x01000193);
    digest = Math.imul(digest ^ result.digest[1], 0x01000193);
    detachments += Number(result.detachedOut) + Number(result.detachedBack);
  }
  return {
    firstSequence, lastSequence: sequence, timings, detachments,
    digest: (digest >>> 0).toString(16).padStart(8, '0'),
    checkedWords: requests * (read === 'probe' ? 9 : fixture.words),
  };
}

function close() {
  driver?.close();
}

Object.assign(globalThis, { h04: { open, prepare, measure, close } });
