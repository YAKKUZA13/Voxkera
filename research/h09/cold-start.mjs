import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CELLS, fillLane } from './dist/src/kernel.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const destination = process.argv[2] ?? join(root, 'artifacts', 'cold-start.json');
const channel = process.argv[3] ?? 'msedge';
const manifestBytes = await readFile(join(root, 'dist', 'build.json'));
const digest = data => createHash('sha256').update(data).digest('hex');
const assets = new Map(await Promise.all(Object.entries(JSON.parse(manifestBytes).files).map(async ([name, info]) => {
  const data = await readFile(join(root, 'dist', name));
  assert.equal(digest(data), info.sha256);
  return [`/${name}`, data];
})));
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) return response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end();
  response.writeHead(200, {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store',
    'Content-Type': request.url.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(asset);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const url = `http://127.0.0.1:${server.address().port}/index.html`;
const conditions = ['main', 'worker', 'arv', 'webgpu'];
const iterations = 2048;
const version = 1;
const target = new Float64Array(CELLS);
const expected = [0, 1].map(lane => fillLane(target, lane, version, iterations));
const rows = [];

async function run(mode, repetition, position) {
  const browser = await chromium.launch({ channel, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 1 });
    const loadStart = performance.now();
    const response = await page.goto(url);
    assert.ok(response?.ok());
    const pageLoadMs = performance.now() - loadStart;
    const trial = await page.evaluate(async ({ mode, version, iterations, size }) => {
      const { makeBackend } = await import(new URL('./src/backends.mjs', location.href).href);
      const target = new Float64Array(size);
      const start = performance.now();
      const backend = await makeBackend(mode);
      if (backend.unsupported) return { unsupported: backend.unsupported };
      const initMs = performance.now() - start;
      try {
        const hashes = await backend.step(1, version, iterations, target);
        const firstSnapshotMs = performance.now() - start;
        return { initMs, firstSnapshotMs, hashes, gpu: backend.info ?? null };
      } finally {
        backend.close();
      }
    }, { mode, version, iterations, size: CELLS });
    if (!trial.unsupported) assert.deepEqual(trial.hashes, expected);
    return { mode, repetition, position, pageLoadMs, browser: browser.version(), ...trial };
  } finally {
    await browser.close();
  }
}

try {
  for (let repetition = 0; repetition < 5; repetition++) {
    const basis = repetition < 4 ? conditions : conditions.slice().reverse();
    const shift = repetition % basis.length;
    const order = [...basis.slice(shift), ...basis.slice(0, shift)];
    for (const [position, mode] of order.entries()) rows.push(await run(mode, repetition + 1, position));
  }
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, JSON.stringify({
    environment: { channel, timestamp: new Date().toISOString(), node: process.version,
      buildSha256: digest(manifestBytes), sourceSha256: digest(await readFile(fileURLToPath(import.meta.url))) },
    iterations, version, expected, rows,
  }, null, 2) + '\n');
  console.log(`H09 cold start: ${rows.length} separate browser sessions`);
} finally {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
