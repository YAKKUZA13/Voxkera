import { transform, type Job, type LaneResult } from './work.js';

export const FIELDS = { x: 0, y: 1, vx: 2, vy: 3, tx: 4, ty: 5 } as const;
export type Request = { kind: 'open' } | { kind: 'attach'; buffer: SharedArrayBuffer; status: SharedArrayBuffer; lane: number; stride: number; offset: number } |
  { kind: 'step'; job: Job; version: number };
export type Reply = { kind: 'open' } | { kind: 'attach' } |
  ({ kind: 'step'; version: number } & LaneResult);

let data: Float64Array;
let ready: Int32Array;
let lane: number;
let stride: number;
let offset: number;
const worker = crypto.randomUUID();

self.onmessage = ({ data: request }: MessageEvent<Request>) => {
  let reply: Reply;
  switch (request.kind) {
    case 'open':
      reply = { kind: 'open' };
      break;
    case 'attach':
      data = new Float64Array(request.buffer);
      ready = new Int32Array(request.status);
      lane = request.lane;
      stride = request.stride;
      offset = request.offset;
      reply = { kind: 'attach' };
      break;
    case 'step': {
      const { lo, hi, rounds } = request.job;
      const started = performance.now();
      let sum = 0;
      for (let i = lo; i < hi; i++) {
        const index = i * stride + offset;
        const x = transform(data[index + FIELDS.x], data[index + FIELDS.vx], rounds);
        const y = transform(data[index + FIELDS.y], data[index + FIELDS.vy], rounds);
        data[index + FIELDS.tx] = x;
        data[index + FIELDS.ty] = y;
        sum += x + y;
      }
      Atomics.store(ready, lane, request.version);
      reply = { kind: 'step', version: request.version, sum, kernelMs: performance.now() - started, worker };
      break;
    }
  }
  self.postMessage(reply);
};
