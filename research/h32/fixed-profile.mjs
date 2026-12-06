import { profileCases, fixtureId } from './profile-config.mjs';
import { createFixture, snapshot, seed } from './fixtures.mjs';
import { bufferLayout, copyReadback } from './gpu-compute.mjs';
import { classify } from './unit-faces.mjs';

async function fixedGPU(context, packets, read, proof = false) {
  const { device, compute } = context;
  const jobs = [], copies = [];
  const start = performance.now();
  let uploadBytes = 0;
  let readbackBytes = 0;
  try {
    const encoder = device.createCommandEncoder();
    for (const { input, epoch } of packets) {
      const job = compute.allocate(input.side, 0);
      jobs.push(job);
      uploadBytes += compute.upload(job, input, epoch);
      compute.encode(encoder, job, { fixedOnly: true });
      if (read) {
        const copy = copyReadback(device, encoder, job, ['masks']);
        readbackBytes += copy.bytes;
        copies.push(copy);
      }
    }
    device.queue.submit([encoder.finish()]);
    const submitted = performance.now();
    if (read) {
      const results = await Promise.all(copies.map(copy => copy.read()));
      if (proof) {
        for (const [index, { input }] of packets.entries()) {
          const expected = classify(input);
          const actual = results[index].masks;
          if (expected.length !== actual.length || expected.some((value, i) => value !== actual[i])) {
            throw new Error('Fixed-only dispatch disagrees with TS output');
          }
        }
      }
    } else {
      await device.queue.onSubmittedWorkDone();
    }
    const end = performance.now();
    if (context.state.lost || context.state.errors.length) throw new Error('WebGPU fixed dispatch failed');
    return { completionMs: end - start, cpuPrepareEncodeSubmitMs: submitted - start,
      queueOrReadbackMs: end - submitted, uploadBytes, readbackBytes };
  } finally {
    for (const copy of copies) copy.destroy();
    for (const job of jobs) job.destroy();
  }
}

async function timestampPipeline(context, packet) {
  if (!context.environment.requestedTimestamp) return { stagesMs: null, reason: 'timestamp-query unavailable' };
  const { device, compute, renderer } = context;
  const binding = bufferLayout(packet.input.side);
  const job = compute.allocate(packet.input.side, binding.capacity);
  const entry = renderer.chunkBinding(packet.input, job.resources.faces, job.resources.status);
  const querySet = device.createQuerySet({ type: 'timestamp', count: 10 });
  const flags = GPUBufferUsage;
  const resolved = device.createBuffer({ size: 256, usage: flags.QUERY_RESOLVE | flags.COPY_SRC });
  const staging = device.createBuffer({ size: 80, usage: flags.MAP_READ | flags.COPY_DST });
  try {
    renderer.camera([packet]);
    compute.upload(job, packet.input, packet.epoch);
    const encoder = device.createCommandEncoder();
    compute.encode(encoder, job, { timestamp: { querySet, offset: 0 } });
    renderer.draw(encoder, [entry], { timestampWrites: {
      querySet, beginningOfPassWriteIndex: 8, endOfPassWriteIndex: 9,
    } });
    encoder.resolveQuerySet(querySet, 0, 10, resolved, 0);
    encoder.copyBufferToBuffer(resolved, 0, staging, 0, 80);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const values = Array.from(new BigUint64Array(staging.getMappedRange()));
    return {
      stagesMs: Object.fromEntries(['classify', 'countScanVoxels', 'scanBlocks', 'emit', 'draw'].map((name, i) => [
        name, Number(values[2 * i + 1] - values[2 * i]) / 1e6,
      ])),
      rawTimestampsNs: values.map(String),
    };
  } finally {
    staging.destroy();
    resolved.destroy();
    querySet.destroy();
    entry.destroy();
    job.destroy();
  }
}

export async function fixedProfile(context, config) {
  const rows = [], timestamps = [];
  for (const scenario of profileCases) {
    const packets = snapshot(createFixture(scenario));
    const id = fixtureId(scenario);
    await fixedGPU(context, packets, true, true);
    const names = ['ts-fixed', 'gpu-fixed', 'gpu-fixed-readback'];
    const rotate = (config.block - 1) % names.length;
    const order = [...names.slice(rotate), ...names.slice(0, rotate)];
    for (let trial = 1; trial <= config.repeats; trial++) {
      for (const variant of order) {
        let metrics;
        if (variant === 'ts-fixed') {
          let outputBytes = 0;
          const start = performance.now();
          for (const { input } of packets) outputBytes += classify(input).byteLength;
          metrics = { completionMs: performance.now() - start, outputBytes, uploadBytes: 0, readbackBytes: 0 };
        } else {
          metrics = await fixedGPU(context, packets, variant === 'gpu-fixed-readback');
        }
        rows.push({ study: 'H32', scenario: id, block: config.block, seed, trial, phase: 'fixed', variant, outcome: 'completed', metrics });
      }
    }
    if (config.block === 1) timestamps.push({ scenario: id, ...await timestampPipeline(context, packets[0]) });
  }
  return { rows, timestamps };
}
