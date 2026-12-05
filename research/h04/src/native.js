import { isDetached, views } from './protocol.js';

export async function makeDriver(mode, maxWords) {
  const shared = mode === 'E' ? new SharedArrayBuffer((maxWords + 2) * 4) : null;
  const slot = shared ? views(shared) : null;
  const worker = new Worker(new URL('./native-worker.js', import.meta.url), { type: 'module', name: `h04-${mode}` });

  function listen(send, receive) {
    return new Promise((resolve, reject) => {
      worker.onmessage = event => {
        const reply = event.data;
        const arrival = performance.now();
        try {
          if (reply.kind === 'error') throw new Error(reply.message);
          receive(reply, arrival, resolve);
        } catch (error) {
          reject(error);
        }
      };
      worker.onerror = event => reject(new Error(event.message || 'Native worker failed'));
      worker.onmessageerror = () => reject(new Error('Invalid native worker reply'));
      send();
    });
  }

  try {
    await listen(
      () => worker.postMessage({ kind: 'open', mode, shared }),
      (reply, _, resolve) => {
        if (reply.kind !== 'ready') throw new Error('Missing native readiness');
        resolve();
      },
    );
    return {
      slot,
      send(request) {
        const buffer = mode === 'D' ? request.payload.buffer : null;
        let postMs;
        let detachedOut = null;
        let ack;
        return listen(() => {
          const started = performance.now();
          worker.postMessage(request, buffer ? [buffer] : []);
          postMs = performance.now() - started;
          if (buffer) {
            detachedOut = isDetached(buffer);
            if (!detachedOut) throw new Error('Sender kept transfer buffer');
          }
        }, (reply, arrival, resolve) => {
          if (reply.kind === 'ack' && !ack) {
            ack = { reply: reply.result, arrival, postMs, payload: reply.payload, detachedOut, detachedBack: null };
            if (!buffer) resolve(ack);
            return;
          }
          if (!buffer || !ack || reply.kind !== 'detached' || reply.sequence !== request.sequence || !reply.detached) {
            throw new Error('Missing confirmation that worker detached the returned buffer');
          }
          ack.detachedBack = true;
          resolve(ack);
        });
      },
      close() {
        worker.terminate();
      },
    };
  } catch (error) {
    worker.terminate();
    throw error;
  }
}
