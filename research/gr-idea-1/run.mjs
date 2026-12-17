import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { fixtures, worker } from './build.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const variants = await fixtures();
const pairs = Number(process.argv[2] ?? 30);
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'msedge' });
const rows = [];
const p95 = values => values.toSorted((a,b) => a-b)[Math.ceil(values.length * .95)-1];

async function setup(pooled) {
  const page = await browser.newPage();
  await page.route('https://localhost/**', route => route.fulfill({ headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }, contentType: 'text/html', body: '<body></body>' }));
  await page.goto('https://localhost/');
  const cdp = await page.context().newCDPSession(page);
  const url = await page.evaluate(({ code, sources }) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const worker = new Worker(url);
    const input = [];
    onkeydown = event => input.push(performance.now() - event.timeStamp);
    window.batch = async () => {
      const requests = sources.map((text, id) => ({ id, source: new TextEncoder().encode(text), maxPreparedBytes: 2 ** 28 }));
      const replies = [];
      input.length = 0;
      const start = performance.now();
      await new Promise((resolve, reject) => {
        worker.onerror = e => reject(Error(e.message));
        worker.onmessage = ({ data }) => {
          if (data.error || data.id !== replies.length) return reject(Error(data.error || 'Invalid reply'));
          replies.push(data);
          if (replies.length === sources.length) resolve();
        };
        for (const request of requests) {
          worker.postMessage(request, [request.source.buffer]);
          if (request.source.byteLength) reject(Error('Input transfer failed'));
        }
      });
      const ms = performance.now() - start;
      const delays = input.slice();
      await window.finished();

      const totals = {};
      let output = 0, transfers = requests.length;
      const hash = async buffer => new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)).toHex();
      const digests = await Promise.all(replies.map(async ({ prepared, stats }) => {
        for (const [k,v] of Object.entries(stats))
          totals[k] = k === 'retained' ? Math.max(totals[k] || 0,v) : (totals[k] || 0)+v;
        output += prepared.geometryBytes;
        transfers += prepared.parts.length;
        return Promise.all(prepared.parts.map(async part => {
          const { positions, normals, colors, indices, name, ranges } = part;
          if (!positions.byteLength || [normals, colors, indices].some(a => a.buffer !== positions.buffer))
            throw Error('Invalid output storage');
          return [name, ranges, indices.BYTES_PER_ELEMENT, await hash(positions.buffer)];
        }));
      }));
      return { ms, delays, mesh: replies.map(r => r.prepared.meshMs), ...totals, output, transfers,
        digest: await hash(new TextEncoder().encode(JSON.stringify(digests))) };
    };
    return url;
  }, { code: await worker(pooled), sources: variants.map(v => v.text) });
  const monitor = await browser.newBrowserCDPSession();
  let target;
  for (let attempt = 0; attempt < 100 && !target; attempt++) {
    await page.waitForTimeout(20);
    const targets = await monitor.send('Target.getTargets');
    target = targets.targetInfos.find(t => t.url === url);
  }
  assert.ok(target, 'Missing worker target');
  const { sessionId } = await monitor.send('Target.attachToTarget', { targetId: target.targetId });
  let id = 0;
  function usage() {
    return new Promise((resolve, reject) => {
      const message = JSON.stringify({ id: ++id, method: 'Runtime.getHeapUsage' });
      const timer = setTimeout(() => reject(Error('Heap sampling timed out')), 3000);
      monitor.once('Target.receivedMessageFromTarget', event => {
        clearTimeout(timer);
        const { result } = JSON.parse(event.message);
        resolve(result.usedSize + result.backingStorageSize);
      });
      monitor.send('Target.sendMessageToTarget', { sessionId, message }).catch(reject);
    });
  }
  let running = false;
  await page.exposeFunction('finished', () => { running = false; });
  return async pair => {
    const samples = [];
    running = true;
    const sample = async () => {
      while (running) {
        const [main, background] = await Promise.all([cdp.send('Runtime.getHeapUsage'), usage()]);
        if (!running) break;
        samples.push(main.usedSize + main.backingStorageSize + background);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA' });
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    };
    const pending = sample();
    const row = await page.evaluate(() => window.batch()).finally(() => { running = false; });
    await pending;
    assert.ok(row.delays.length && samples.length && samples.every(Number.isFinite));
    assert.equal(row.detached, 0);
    assert.equal(row.digest, rows[0]?.digest ?? row.digest);
    rows.push({ pair, pooled, peak: Math.max(...samples), samples: samples.length, ...row });
  };
}

try {
  const arms = [await setup(false), await setup(true)];
  for (let pair = -2; pair < pairs; pair++) {
    await arms[pair & 1](pair);
    await arms[1 - (pair & 1)](pair);
  }
  const summary = [false,true].map(pooled => {
    const data = rows.filter(r => r.pooled === pooled && r.pair >= 0);
    const mean = fn => data.reduce((s,r) => s + fn(r), 0) / data.length;
    return { pooled, bytes: mean(r => r.ids+r.grid+r.scratch), mesh: p95(data.flatMap(r => r.mesh)),
      input: p95(data.flatMap(r => r.delays)), makespan: mean(r => r.ms), peak: Math.max(...data.map(r => r.peak)),
      hits: mean(r => r.hits), misses: mean(r => r.misses), fallback: mean(r => r.fallback) };
  });
  console.table(summary);
  const report = { revision: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
    browser: browser.version(), hashes: variants.map(v => v.hash), summary, rows };
  writeFileSync(new URL(pairs === 30 ? 'results.json' : 'pilot.log', import.meta.url), JSON.stringify(report) + '\n');
} finally {
  await browser.close();
}
