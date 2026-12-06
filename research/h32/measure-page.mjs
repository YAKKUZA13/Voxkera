import { maxQuads } from '../../examples/terrain/src/meshing-protocol.ts';
import { readMeshBuffers } from '../../examples/terrain/src/mesh-buffers.ts';
import { createMeshingJob, openMaskKernel } from '../v05/src/kernel.mjs';
import { mainScenarios, readbackExcluded, variants, sizes, batches } from './campaign.mjs';
import { editFixture, createFixture, snapshot, seed } from './fixtures.mjs';
import { bufferLayout, copyReadback, preflight, BATCH_BUDGET } from './gpu-compute.mjs';
import { createPublication } from './publication.mjs';
import { classify, compact, decodeGeometry, worstFaceCount } from './unit-faces.mjs';

const gpuResident = 'gpu-resident';
const gpuReadback = 'gpu-readback-expanded';
const wasmScalar = 'greedy-wasm-scalar';
const unitTS = 'unit-ts';
const greedyTS = 'greedy-ts';

function sum(entries, mapper) {
  return entries.reduce((result, entry) => result + mapper(entry), 0);
}

function prepare(scenario) {
  if (scenario.edit) {
    const { initial, world, generations } = editFixture(scenario.edit, scenario.regionSide);
    if (generations.some(generation => generation.dirty.length === 0)) throw new Error('Empty edit replay');
    return { world, initial, generations: generations.map(generation => generation.dirty) };
  }
  const world = createFixture(scenario);
  const initial = snapshot(world);
  return { world, initial, generations: [initial] };
}

async function digestInput({ generations }) {
  const encoder = new TextEncoder();
  const parts = generations.flatMap(packets => packets.flatMap(({ id, epoch, revision, dependencies, input }) => [
    encoder.encode(JSON.stringify([id, epoch, revision, dependencies, input.origin, input.side]) + '\n'), input.halo,
  ]));
  const bytes = new Uint8Array(sum(parts, part => part.length));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
}

function planGpu(context, packets, readback) {
  const plans = packets.map(({ input }) => bufferLayout(input.side));
  const extra = context.renderer.logicalBytes + sum(plans, plan => 16 + (readback ? plan.sizes.faces + plan.sizes.status : 0));
  return { ...preflight(context.device, plans, extra), plans };
}

async function operation(context, jobs, variant, prepared, scenario, trial) {
  const { device, compute, renderer } = context;
  const { generations, world } = prepared;
  const isResident = variant === gpuResident, isReadback = variant === gpuReadback;
  const isGpu = isResident || isReadback;
  const { initial } = prepared;
  const publication = createPublication(context);
  const metrics = {
    firstReadyMs: null, completionMs: null, cpuPrepareMs: 0, cpuQueueWriteMs: 0, cpuEncodeMs: 0,
    gpuComputeQueueMs: null, gpuRenderQueueMs: isResident ? null : 0, computeAndRenderQueueMs: isResident ? 0 : null,
    readbackWaitMs: 0, cpuReemissionMs: 0,
    uploadBytes: renderer.camera(initial), readbackBytes: 0, geometryReadbackBytes: 0, dispatches: 0,
    vertexCount: null, indexCount: null, faces: null, drawCalls: 0, peakGpuLogicalBytes: renderer.logicalBytes,
    scratchLogicalBytes: 0, outputLogicalBytes: 0, wasmKernelInvocations: 0, wasmKernelMs: 0,
  };
  if (isReadback && readbackExcluded(scenario)) {
    return { outcome: 'unsupported', reason: 'frozen-expanded-readback-budget', metrics: null };
  }
  if (variant === wasmScalar && !jobs.mask) return { outcome: 'unsupported', reason: jobs.wasmUnavailable, metrics: null };
  if (isGpu) {
    for (const packets of generations) {
      const plan = planGpu(context, packets, isReadback);
      if (!plan.accepted) return { outcome: 'unsupported', reason: plan.reason, requestedLogicalBytes: plan.total, metrics: null };
    }
  }

  const started = performance.now();
  const allDrawables = [];
  let liveBytes = renderer.logicalBytes;
  let computeScratchBytes = 0;
  const bump = bytes => {
    liveBytes += bytes;
    metrics.peakGpuLogicalBytes = Math.max(metrics.peakGpuLogicalBytes, liveBytes);
    if (liveBytes > BATCH_BUDGET) throw new RangeError('H32 logical GPU budget exceeded');
  };
  const cpu = jobs[variant];

  async function cohort(packets, first) {
    const renderRows = [];
    let encoder;
    if (isGpu) {
      let mark = performance.now();
      const command = device.createCommandEncoder();
      const copies = [];
      for (const packet of packets) {
        const { input, epoch } = packet;
        const plan = bufferLayout(input.side);
        const scratchBytes = plan.total - plan.sizes.faces;
        bump(plan.total);
        const job = compute.allocate(input.side);
        allDrawables.push(job);
        computeScratchBytes += scratchBytes;
        metrics.scratchLogicalBytes = Math.max(metrics.scratchLogicalBytes, computeScratchBytes);
        let stage = performance.now();
        metrics.cpuPrepareMs += stage - mark;
        metrics.uploadBytes += compute.upload(job, input, epoch);
        mark = performance.now();
        metrics.cpuQueueWriteMs += mark - stage;
        metrics.dispatches += compute.encode(command, job);
        stage = performance.now();
        metrics.cpuEncodeMs += stage - mark;
        if (isReadback) {
          const bytes = plan.sizes.faces + plan.sizes.status;
          bump(bytes);
          const copy = copyReadback(device, command, job, ['status', 'faces']);
          metrics.readbackBytes += copy.bytes;
          metrics.geometryReadbackBytes += plan.sizes.faces;
          allDrawables.push(copy);
          copies.push({ packet, copy, job });
        } else {
          bump(16);
          const bound = renderer.chunkBinding(input, job.resources.faces, job.resources.status);
          allDrawables.push(bound);
          metrics.outputLogicalBytes += plan.sizes.faces;
          renderRows.push({ packet, entry: bound, generation: epoch, scratchBytes });
        }
        mark = performance.now();
      }
      if (isReadback) {
        const submitted = performance.now();
        device.queue.submit([command.finish()]);
        metrics.cpuEncodeMs += performance.now() - submitted;
        const beforeRead = performance.now();
        const results = await Promise.all(copies.map(({ copy }) => copy.read()));
        metrics.readbackWaitMs += performance.now() - beforeRead;
        for (const [{ packet, copy, job }, { status, faces }] of copies.map((record, i) => [record, results[i]])) {
          copy.destroy();
          job.destroy();
          liveBytes -= copy.bytes + job.plan.total;
          computeScratchBytes -= job.plan.total - job.plan.sizes.faces;
          if (status[5]) throw new Error('Readback overflow after worst-case preflight');
          const beforeEmit = performance.now();
          const geometry = decodeGeometry(packet.input, faces.subarray(0, status[1]));
          const positions = Float32Array.from(geometry.positions);
          const colors = Float32Array.from(geometry.colors);
          const indices = Uint32Array.from(geometry.indices);
          metrics.cpuReemissionMs += performance.now() - beforeEmit;
          const beforeUpload = performance.now();
          const predicted = Math.max(4, positions.byteLength) + Math.max(4, colors.byteLength) + Math.max(4, indices.byteLength);
          bump(predicted);
          const entry = renderer.geometryUpload(positions, colors, indices);
          metrics.outputLogicalBytes += entry.bytes;
          metrics.uploadBytes += entry.uploadBytes;
          metrics.cpuQueueWriteMs += performance.now() - beforeUpload;
          metrics.vertexCount = (metrics.vertexCount ?? 0) + positions.length / 3;
          metrics.indexCount = (metrics.indexCount ?? 0) + indices.length;
          metrics.faces = (metrics.faces ?? 0) + status[1];
          allDrawables.push(entry);
          renderRows.push({ packet, entry, status, generation: packet.epoch });
        }
      } else {
        encoder = command;
      }
    } else {
      for (const packet of packets) {
        const { input } = packet;
        const begin = performance.now();
        const result = cpu(input);
        const afterCpu = performance.now();
        metrics.cpuPrepareMs += afterCpu - begin;
        metrics.wasmKernelInvocations += Number(result.timing?.kernelMs !== undefined);
        metrics.wasmKernelMs += result.timing?.kernelMs ?? 0;
        let entry;
        if (variant === unitTS) {
          bump(Math.max(4, result.words.byteLength) + 16);
          entry = renderer.compactUpload(input, result.words);
          metrics.vertexCount = (metrics.vertexCount ?? 0) + result.count * 6;
          metrics.faces = (metrics.faces ?? 0) + result.count;
        } else {
          const mesh = readMeshBuffers(result.buffer, maxQuads(input.side, 'exact'));
          const views = [mesh.positions, mesh.colors, mesh.indices];
          bump(sum(views, view => Math.max(4, Math.ceil(view.byteLength / 4) * 4)));
          entry = renderer.geometryUpload(...views);
          metrics.vertexCount = (metrics.vertexCount ?? 0) + mesh.positions.length / 3;
          metrics.indexCount = (metrics.indexCount ?? 0) + mesh.indices.length;
          metrics.faces = (metrics.faces ?? 0) + mesh.materialIds.length;
        }
        metrics.outputLogicalBytes += entry.bytes;
        metrics.uploadBytes += entry.uploadBytes;
        metrics.cpuQueueWriteMs += performance.now() - afterCpu;
        allDrawables.push(entry);
        renderRows.push({ packet, entry, generation: packet.epoch });
      }
    }
    for (const row of renderRows) {
      const admitted = publication.admit({
        ...row,
        // Edited fixtures replay archived immutable snapshots in order. Their
        // current dependency stamp was captured at each real edit boundary.
        world: scenario.edit ? null : world,
      });
      if (!admitted) throw new Error(`Publication rejected: ${publication.attempts.at(-1).reason}`);
      scene.set(row.packet.id, admitted);
    }
    const beforeDraw = performance.now();
    encoder ??= device.createCommandEncoder();
    metrics.drawCalls += publication.draw(encoder, [...scene.values()], { repeats: scenario.draws ?? 1 });
    device.queue.submit([encoder.finish()]);
    const wait = performance.now();
    metrics.cpuEncodeMs += wait - beforeDraw;
    await device.queue.onSubmittedWorkDone();
    if (context.state.lost) throw new Error('Device lost during render');
    if (context.state.errors.length) throw new Error(context.state.errors.join('\n'));
    const finished = performance.now();
    if (isResident) metrics.computeAndRenderQueueMs += finished - wait;
    else metrics.gpuRenderQueueMs += finished - wait;
    if (first) metrics.firstReadyMs = finished - started;
  }

  const scene = new Map();
  try {
    for (const packets of generations) {
      await cohort(packets.slice(0, 1), metrics.firstReadyMs === null);
      if (packets.length > 1) await cohort(packets.slice(1), false);
    }
    metrics.completionMs = performance.now() - started;
    if (isResident && metrics.geometryReadbackBytes !== 0) throw new Error('Resident operation read geometry');
    return { outcome: 'completed', metrics, generations: generations.length, inputChunks: sum(generations, group => group.length), started, trial };
  } catch (error) {
    return { outcome: 'failed', reason: error.message, metrics };
  } finally {
    for (const resource of allDrawables.reverse()) resource.destroy();
  }
}

function controls(mask) {
  const scratch = new Map();
  return {
    [unitTS](input) {
      let masks = scratch.get(input.side);
      if (!masks) {
        masks = new Uint32Array(input.side ** 3 * 2);
        scratch.set(input.side, masks);
      }
      return compact(classify(input, masks), worstFaceCount(input.side));
    },
    [greedyTS]: createMeshingJob(null),
    [wasmScalar]: createMeshingJob(mask),
  };
}

export async function measure(context, config) {
  let mask = null;
  let wasmUnavailable = 'pinned-scalar-artifact-not-supplied';
  if (config.wasm) {
    try { mask = await openMaskKernel('scalar'); }
    catch (error) { wasmUnavailable = error.message; }
  }
  const jobs = { ...controls(mask), mask, wasmUnavailable };
  const rows = [];
  const coverage = sizes.flatMap(side => batches.map(batch => {
    const size = bufferLayout(side);
    const plan = preflight(context.device, Array(batch).fill(size), context.renderer.logicalBytes + 16 * batch);
    return { side, batch, ...plan };
  }));
  try {
    const selected = mainScenarios.filter(scenario => !config.cases || config.cases.includes(scenario.id));
    for (const scenario of selected) {
      const prepared = prepare(scenario);
      const inputSha256 = await digestInput(prepared);
      const rotated = variants.map((_, i) => variants[(i + config.block) % variants.length]);
      for (const [phase, repeats] of [['cold-job', 1], ['warm', config.repeats]]) {
        for (let trial = 1; trial <= repeats; trial++) {
          const order = trial % 2 === 0 ? [...rotated].reverse() : rotated;
          for (const variant of order) {
            const result = await operation(context, jobs, variant, prepared, scenario, trial);
            rows.push({ study: 'H32', scenario: scenario.id, seed, inputSha256, block: config.block, trial, phase, variant, ...result });
          }
        }
      }
    }
    return { rows, coverage, wasm: mask?.cold ?? { reason: wasmUnavailable } };
  } finally {
    mask?.close();
  }
}

export async function makeInputReplay(context) {
  const jobs = controls(null);
  const selected = mainScenarios.filter(entry => ['mixed-32-4', 'mixed-32-4-render-load'].includes(entry.id));
  const fixtures = new Map(selected.map(scenario => [scenario.id, { scenario, fixture: prepare(scenario) }]));
  let running = null;
  return {
    async arm({ id, variant, block, trial }) {
      if (running) throw new Error('Pending input replay');
      const { scenario, fixture } = fixtures.get(id);
      if (![unitTS, gpuResident].includes(variant)) throw new Error('Invalid input replay control');
      const frames = [];
      let frameCallback;
      const observe = timestamp => {
        frames.push(timestamp);
        frameCallback = requestAnimationFrame(observe);
      };
      await new Promise(resolve => requestAnimationFrame(timestamp => { observe(timestamp); resolve(); }));
      running = new Promise((resolve, reject) => {
        const handle = async event => {
          if (event.code !== 'KeyD') return;
          window.removeEventListener('keydown', handle);
          clearTimeout(timeout);
          const handlerAt = performance.now();
          try {
            if (!event.isTrusted) throw new Error('Synthetic H32 input');
            const result = await operation(context, jobs, variant, fixture, scenario, trial);
            const completion = performance.now();
            await new Promise(resolveFrame => requestAnimationFrame(resolveFrame));
            const differences = [];
            for (let i = 1; i < frames.length; i++) {
              if (frames[i] >= handlerAt && frames[i - 1] <= completion) differences.push(frames[i] - frames[i - 1]);
            }
            resolve({
              study: 'H32', scenario: id, block, trial, seed, variant, phase: 'input', ...result,
              input: {
                trusted: event.isTrusted, eventAt: event.timeStamp, handlerAt, completion,
                firstDrawFenceAt: result.started === undefined || result.metrics?.firstReadyMs === null ? null
                  : result.started + result.metrics.firstReadyMs,
                frames, intervals: differences,
              },
            });
          } catch (error) {
            reject(error);
          } finally {
            cancelAnimationFrame(frameCallback);
          }
        };
        const timeout = setTimeout(() => {
          cancelAnimationFrame(frameCallback);
          window.removeEventListener('keydown', handle);
          reject(new Error('H32 trusted input timeout'));
        }, 5000);
        window.addEventListener('keydown', handle);
      });
    },
    async result() {
      try { return await running; }
      finally { running = null; }
    },
  };
}
