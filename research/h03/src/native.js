function receive(worker, args) {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = event => reject(new Error(event.message || 'Worker failed'));
    worker.onmessageerror = () => reject(new Error('Invalid worker reply'));
    if (args) worker.postMessage(args);
  });
}

export async function makePool(size) {
  const workers = [];
  function close() {
    for (const worker of workers.splice(0)) worker.terminate();
  }
  try {
    await Promise.all(Array.from({ length: size }, async () => {
      const worker = new Worker(new URL('./native-worker.js', import.meta.url), { type: 'module', name: 'h03-native' });
      workers.push(worker);
      if (!(await receive(worker)).ready) throw new Error('Missing worker readiness');
    }));
    return {
      async send(index, args) {
        const reply = await receive(workers[index], args);
        if (!reply.result) throw new Error('Missing native result');
        return reply.result;
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
