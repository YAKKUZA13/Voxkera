import type { GreedyGeometry, Voxel } from '@voxkera/voxel-core';
import { assertGeometry, fields, stamp, unpack, type Geometry, type MeshResult, type Mode, type Part } from './mesh-work';

type Node = Part & { children: Node[] };
type Ticket = ReturnType<typeof newTicket>;
type Codec = { start: number; end: number; bytes: number };
type NativeStats = { postStart: number; postEnd: number; detached: boolean };
type Reply = { job?: number; ready?: true; result?: MeshResult; packed?: Parameters<typeof unpack>[0]; finished?: number; stats?: NativeStats; error?: string };

const globals = globalThis as typeof globalThis & {
  __h01CaptureOnBoot?: boolean;
};
const workers: Worker[] = [];
const outstanding = new Map<string, Ticket>();
const captured: { hash: string; request: string | null; parts: (Part & Geometry & { ms: number })[] }[] = [];
let arv: typeof import('./arv-page') | undefined;
let mode: Mode = 'A';
let capture = Boolean(globals.__h01CaptureOnBoot);
let nextTicket: Ticket | undefined;
let serial = 0;
let jobSerial = 0;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((pass, fail) => { resolve = pass; reject = fail; });
  return { promise, resolve, reject };
}

function newTicket(label: string, hold: boolean) {
  return {
    label, started: 0, hold,
    preparing: deferred<void>(), release: deferred<void>(),
    done: deferred<{ status: string; ms: number; hash: string }>(),
    telemetry: { templateMs: 0, meshWallMs: 0, parts: 0, numericBytes: 0 },
  };
}

function newWorker() {
  const worker = new Worker(new URL('./native-worker.ts', import.meta.url), { type: 'module' });
  workers.push(worker);
  return new Promise<void>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      worker.onmessage = null;
      worker.onerror = null;
      if (data.ready) resolve();
      else reject(new Error('Worker readiness missing'));
    };
    worker.onerror = error => reject(new Error(error.message || 'Worker startup failed'));
  });
}

function nativeJob(worker: Worker, parts: Part[], probe?: string) {
  return new Promise<{ parts: Geometry[]; finished: number; arrived: number; restored: number; stats?: NativeStats }>((resolve, reject) => {
    const job = ++jobSerial;
    let payload: { parts: Geometry[]; finished: number; arrived: number; restored: number } | undefined;
    const onError = (error: ErrorEvent) => fail(new Error(error.message || 'Worker failed'));
    const onMessageError = () => fail(new Error('Worker response could not be decoded'));
    const clean = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onMessageError);
    };
    const fail = (error: Error) => { clean(); reject(error); };
    const onMessage = (event: MessageEvent<Reply>) => {
      const arrived = stamp();
      const reply = event.data;
      if (reply.job !== job) return;
      if (reply.error) { fail(new Error(reply.error)); return; }
      if (reply.stats) {
        if (!payload) { fail(new Error('Missing geometry response')); return; }
        clean();
        resolve({ ...payload, stats: reply.stats });
        return;
      }
      if (!reply.result && (!reply.packed || reply.finished === undefined)) {
        fail(new Error('Worker did not return geometry'));
        return;
      }
      const geometry = reply.result?.parts ?? unpack(reply.packed!);
      payload = { parts: geometry, finished: reply.result?.finished ?? reply.finished!, arrived, restored: stamp() };
      if (!probe) { clean(); resolve(payload); }
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onMessageError);
    try { worker.postMessage({ job, parts, transfer: mode === 'D', probe }); } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

async function open(next: Mode, count: number) {
  if (mode !== 'A' || workers.length) throw new Error('Open a fresh app context for each mode');
  mode = next;
  if (mode === 'F') {
    arv = await import('./arv-page');
    await arv.start({ workers: count });
  }
  if (mode === 'C' || mode === 'D') await Promise.all(Array.from({ length: count }, newWorker));
  concurrency = count;
}

let concurrency = 0;

function flatten(root: Node, result: Part[] = []): Part[] {
  if (root.voxels.length) result.push({ name: root.name, voxels: root.voxels });
  for (const child of root.children) flatten(child, result);
  return result;
}

async function computeParts(parts: Part[]) {
  const count = Math.min(parts.length, concurrency);
  const results = await Promise.all(Array.from({ length: count }, async (_, index) => {
    const batch = parts.slice(Math.floor(index * parts.length / count), Math.floor((index + 1) * parts.length / count));
    if (mode === 'F') return arv!.run(arv!.meshWork, arv!.copyParts(batch));
    return nativeJob(workers[index]!, batch);
  }));
  return results.flatMap(result => result.parts);
}

function template(hash: string, root: Node, ticket?: Ticket) {
  const started = performance.now();
  ticket?.preparing.resolve();
  const parts: typeof captured[number]['parts'] = [];
  let meshes: Map<string, GreedyGeometry> | undefined;
  let meshWallMs = 0;
  let numericBytes = 0;
  let count = 0;
  return {
    prepare: mode === 'A' ? undefined : async () => {
      const start = performance.now();
      const expected = flatten(root);
      const result = await computeParts(expected);
      if (result.length !== expected.length || result.some((part, index) => part.name !== expected[index]!.name)) {
        throw new Error('Worker results lost part identity or order');
      }
      meshes = new Map(result.map(({ name, mesh }) => [name, mesh]));
      meshWallMs = performance.now() - start;
    },
    mesh(name: string, voxels: Voxel[], compute: (voxels: Voxel[], flat: boolean) => GreedyGeometry) {
      const start = performance.now();
      const mesh = meshes ? meshes.get(name) : compute(voxels, false);
      if (!mesh) throw new Error(`Worker omitted ${name}`);
      const ms = performance.now() - start;
      if (!meshes) meshWallMs += ms;
      count++;
      numericBytes += 8 * fields.reduce((sum, field) => sum + (mesh[field]?.length ?? 0), 0);
      if (capture) parts.push({ name, voxels, mesh, ms });
      return mesh;
    },
    finish() {
      if (meshes && count !== meshes.size) throw new Error('Unexpected mesh results were left unused');
      if (ticket) ticket.telemetry = { templateMs: performance.now() - started, meshWallMs, parts: count, numericBytes };
      if (capture) captured.push({ hash, request: ticket?.label ?? null, parts });
    },
  };
}

function submit(bytes: number[], label: string, hold = false) {
  if (outstanding.has(label) || nextTicket) throw new Error(`Duplicate or reentrant request ${label}`);
  const input = document.querySelector<HTMLInputElement>('#asset-import')!;
  if (input.disabled) throw new Error('Copper Relay is still loading');
  const files = new DataTransfer();
  files.items.add(new File([new Uint8Array(bytes)], `${label}.json`, { type: 'application/json' }));
  input.files = files.files;
  const ticket = newTicket(label, hold);
  outstanding.set(label, ticket);
  nextTicket = ticket;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  if (nextTicket) throw new Error('Native file handler did not receive the request');
  return ticket;
}

function begin() {
  const ticket = nextTicket;
  nextTicket = undefined;
  if (ticket) ticket.started = stamp();
  return ticket;
}

function afterLoad(ticket?: Ticket) {
  return ticket?.hold ? ticket.release.promise : undefined;
}

function finish(ticket: Ticket | undefined, status: string, hash: string) {
  if (!ticket || !outstanding.delete(ticket.label)) return;
  ticket.done.resolve({ status, hash, ms: stamp() - ticket.started });
}

async function imports(bytes: number[], count: number) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const ticket = submit(bytes, `import-${serial++}`);
    const result = await ticket.done.promise;
    if (result.status !== 'frame') throw new Error(`Import failed: ${result.status} ${result.hash}`);
    rows.push({ ...result, ...ticket.telemetry });
  }
  return rows;
}

async function race(oldBytes: number[], newBytes: number[]) {
  const older = submit(oldBytes, 'older', true);
  await Promise.race([older.preparing.promise, older.done.promise.then(result => { throw new Error(`Old import failed before meshing: ${result.status}`); })]);
  const newer = submit(newBytes, 'newer');
  try {
    const accepted = await newer.done.promise;
    if (accepted.status !== 'frame') throw new Error('New request did not render');
    older.release.resolve();
    const stale = await older.done.promise;
    if (stale.status !== 'discarded' || stale.hash === accepted.hash || document.body.dataset.gameReady !== accepted.hash) {
      throw new Error('Stale request published or the race did not use distinct recipes');
    }
    return { stale, accepted };
  } finally {
    older.release.resolve();
  }
}

async function transport(parts: Part[], expected: Geometry[], count: number) {
  const rows = [];
  const channel = new BroadcastChannel('h01-codec');
  const sent = new Map<string, ReturnType<typeof deferred<Codec>>>();
  const read = new Map<string, Codec>();
  channel.onmessage = ({ data }) => sent.get(data.id)?.resolve(data);
  Object.defineProperty(globalThis, '__h01CodecRead', {
    configurable: true,
    value: (id: string, stats: Codec) => { read.set(id, stats); },
  });
  try {
    for (let i = 0; i < count; i++) {
      const id = `h01-output-${i}`;
      if (mode === 'F') {
        const encoded = deferred<Codec>();
        sent.set(id, encoded);
        const result = await arv!.run(arv!.meshWork, arv!.copyParts(parts), id);
        const arrived = stamp();
        const write = await encoded.promise;
        const decode = read.get(id);
        if (!decode || decode.bytes !== write.bytes) throw new Error('Missing codec timing or size mismatch');
        assertGeometry(expected, result.parts);
        rows.push({ packMs: write.end - write.start, deliveryMs: decode.start - write.end,
          unpackMs: decode.end - decode.start, totalMs: arrived - result.finished, bytes: write.bytes, detached: null });
        sent.delete(id);
        read.delete(id);
      } else {
        const result = await nativeJob(workers[0]!, parts, id);
        const stats = result.stats!;
        assertGeometry(expected, result.parts);
        if (stats.detached !== (mode === 'D')) throw new Error('Invalid native transfer ownership');
        rows.push({ packMs: stats.postStart - result.finished, postMs: stats.postEnd - stats.postStart,
          deliveryMs: result.arrived - stats.postStart, unpackMs: result.restored - result.arrived,
          totalMs: result.restored - result.finished, bytes: null, detached: stats.detached });
      }
    }
  } finally {
    Reflect.deleteProperty(globalThis, '__h01CodecRead');
    channel.close();
  }
  return rows;
}

Object.assign(globals, { __h01: {
  begin, afterLoad, finish, template, open, imports, race, transport, assertGeometry,
  setCapture: (enabled: boolean) => { capture = enabled; },
  takeTrace: () => captured.splice(0),
} });
