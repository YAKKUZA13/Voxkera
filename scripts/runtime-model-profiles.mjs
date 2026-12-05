import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export async function collectRuntimeProfile(page, output, label, work) {
  const cdp = await page.context().newCDPSession(page);
  const write = (extension, value) => writeFileSync(path.join(output, `${label}.${extension}.gz`), gzipSync(value));
  try {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMinorGC: true,
      includeObjectsCollectedByMajorGC: true });
    const transfer = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.start', { categories: 'devtools.timeline,v8,blink.user_timing,disabled-by-default-v8.gc',
      transferMode: 'ReturnAsStream' });
    await cdp.send('Profiler.start');
    const result = await work();
    const { profile } = await cdp.send('Profiler.stop');
    const heap = await cdp.send('HeapProfiler.stopSampling');
    await cdp.send('Tracing.end');
    const { stream } = await transfer;
    const chunks = [];
    for (;;) {
      const { data, base64Encoded, eof } = await cdp.send('IO.read', { handle: stream });
      chunks.push(Buffer.from(data, base64Encoded ? 'base64' : 'utf8'));
      if (eof) break;
    }
    await cdp.send('IO.close', { handle: stream });
    write('cpuprofile', JSON.stringify(profile));
    write('heapprofile', JSON.stringify(heap.profile));
    write('trace.json', Buffer.concat(chunks));
    return result;
  } finally { await cdp.detach(); }
}
