import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, openSync, writeSync } from 'node:fs';
import { watched } from '../h15/probes.mjs';

export async function workerSessions(cdp) {
  const targets = new Map();
  const pending = new Map();
  const writers = new Map();
  let next = 0;
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (targetInfo.type === 'worker') targets.set(sessionId, {
      sessionId, targetId: targetInfo.targetId, url: targetInfo.url, type: targetInfo.type,
    });
  });
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
    targets.delete(sessionId);
    for (const entry of pending.values()) {
      if (entry.sessionId === sessionId) entry.reject(new Error(`Worker detached during ${entry.method}`));
    }
  });
  cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    const reply = JSON.parse(message);
    if (reply.method === 'HeapProfiler.addHeapSnapshotChunk') writers.get(sessionId)?.(reply.params.chunk);
    const entry = pending.get(reply.id);
    if (entry?.sessionId === sessionId) {
      if (reply.error) entry.reject(new Error(reply.error.message));
      else entry.resolve(reply.result);
    }
  });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });

  async function send(sessionId, method, params = {}, timeout = 10000) {
    assert.ok(targets.has(sessionId), 'CDP worker is no longer attached');
    const id = ++next;
    try {
      return await watched(new Promise((resolve, reject) => {
        pending.set(id, { sessionId, method, resolve, reject });
        cdp.send('Target.sendMessageToTarget', {
          sessionId, message: JSON.stringify({ id, method, params }),
        }).catch(reject);
      }), `worker ${method}`, timeout);
    } finally {
      pending.delete(id);
    }
  }

  return {
    send,
    async usage() {
      return Promise.all([...targets.values()].filter(target => target.url).map(async target => ({
        ...target, ...await send(target.sessionId, 'Runtime.getHeapUsage'),
      })));
    },
    async snapshot(worker, path) {
      const { sessionId } = worker;
      assert.equal(targets.get(sessionId)?.type, 'worker', 'Snapshot must target a worker isolate');
      const file = openSync(path, 'wx');
      const hash = createHash('sha256');
      let bytes = 0;
      let error;
      writers.set(sessionId, chunk => {
        if (error) return;
        try {
          const data = Buffer.from(chunk);
          let cursor = 0;
          while (cursor < data.length) cursor += writeSync(file, data, cursor, data.length - cursor);
          hash.update(data);
          bytes += data.length;
        } catch (failure) {
          error = failure;
        }
      });
      try {
        await send(sessionId, 'HeapProfiler.takeHeapSnapshot', { reportProgress: false }, 300000);
        if (error) throw error;
        assert.ok(bytes > 1000, 'Snapshot stream is empty');
        return { bytes, sha256: hash.digest('hex'), targetType: worker.type };
      } finally {
        writers.delete(sessionId);
        closeSync(file);
      }
    },
  };
}

export async function memoryInfra(cdp) {
  const events = [];
  const checkpoints = [];
  cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value) if (event.args?.dumps) events.push(event);
  });
  await cdp.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: { recordMode: 'recordUntilFull', includedCategories: ['disabled-by-default-memory-infra'], memoryDumpConfig: {} },
  });
  return {
    async capture(phase, pids) {
      const { dumpGuid, success } = await watched(cdp.send('Tracing.requestMemoryDump', {
        deterministic: false, levelOfDetail: 'detailed',
      }), 'MemoryInfra dump', 12000);
      assert.equal(success, true, `MemoryInfra did not report ${phase}`);
      checkpoints.push({ phase, pids, dumpGuid });
    },
    async stop() {
      const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.end');
      const { dataLossOccurred } = await watched(complete, 'MemoryInfra complete', 30000);
      assert.ok(!dataLossOccurred && events.length, 'Incomplete MemoryInfra trace');
      return { checkpoints, events };
    },
  };
}
