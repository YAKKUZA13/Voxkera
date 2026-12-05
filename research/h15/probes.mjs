import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export async function watched(promise, message, ms = 25000) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`Timeout: ${message}`)), ms);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

export function winProbe(script) {
  if (process.platform !== 'win32') throw new Error('H15 process memory probe expects Windows');
  const child = spawn('python', [script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let error;
  child.on('error', value => { error = String(value); });
  child.stdin.on('error', value => { error = String(value); });
  child.stderr.setEncoding('utf8').on('data', data => { error = (error ?? '') + data; });
  return {
    async read(ids) {
      if (error) throw new Error(error);
      if (!ids.length) return new Map();
      child.stdin.write(JSON.stringify(ids) + '\n');
      const result = await watched(reader.next(), 'Windows process memory', 5000);
      if (result.done) throw new Error(error ?? 'Process probe exited without response');
      return new Map(JSON.parse(result.value).map(row => [row.pid, row]));
    },
    close() { child.stdin.end(); },
  };
}

export async function v8Probe(cdp) {
  const targets = new Map();
  const pending = new Map();
  let next = 0;
  let attachError = null;
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (targetInfo.type === 'worker') targets.set(sessionId, { targetId: targetInfo.targetId, url: targetInfo.url });
  });
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => targets.delete(sessionId));
  cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    const reply = JSON.parse(message);
    const resolve = pending.get(`${sessionId}:${reply.id}`);
    if (resolve) resolve(reply.error ? { status: 'unavailable', reason: reply.error.message } :
      { status: 'ok', ...reply.result });
  });
  try {
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  } catch (error) {
    attachError = String(error);
  }
  async function workerUsage(sessionId, info) {
    const id = ++next;
    const key = `${sessionId}:${id}`;
    try {
      const row = await watched(new Promise((resolve, reject) => {
        pending.set(key, resolve);
        cdp.send('Target.sendMessageToTarget', {
          sessionId, message: JSON.stringify({ id, method: 'Runtime.getHeapUsage' }),
        }).catch(reject);
      }), 'worker CDP heap usage', 550);
      return { ...info, ...row };
    } catch (error) {
      return { ...info, status: 'unavailable', reason: String(error) };
    } finally {
      pending.delete(key);
    }
  }
  return {
    async read() {
      const [page, workers] = await Promise.all([
        watched(cdp.send('Runtime.getHeapUsage'), 'page CDP heap usage', 3000)
          .then(result => ({ status: 'ok', ...result }), error => ({ status: 'unavailable', reason: String(error) })),
        Promise.all([...targets].map(([key, info]) => workerUsage(key, info))),
      ]);
      return { page, workers, attachError };
    },
  };
}
