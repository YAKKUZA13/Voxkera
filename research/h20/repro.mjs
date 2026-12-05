// Standalone browser reproduction. Install @arv/threads@0.2.0 beside this file.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const project = process.argv[2] ? resolve(process.argv[2], 'package.json') : import.meta.url;
const require = createRequire(project);
assert.equal(require('@arv/threads/package.json').version, '0.2.0');
const runtime = dirname(require.resolve('@arv/threads'));
const assets = new Map();
for (const name of (await readdir(runtime)).filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
  const source = await readFile(join(runtime, name), 'utf8');
  assets.set(`/runtime/${name.replace(/\.ts$/u, '.js')}`, stripTypeScriptTypes(source)
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1'));
}
assets.set('/runtime/modules.js', `export default { 'job': () => import('../job.js') };`);
assets.set('/job.js', `
  import { SharedArray, register } from './runtime/threads.js';
  let slot;
  function write(start, count, repeat) {
    slot ??= new SharedArray(String, 1);
    for (let i = 0; i < count; i++) {
      const id = repeat ? 0 : start + i;
      const text = 'h20:' + String(id).padStart(10, '0') + 'u'.repeat(66);
      slot[0] = text;
      if (slot[0] !== text) throw new Error('Shared string changed');
      slot[0] = '';
    }
    return count;
  }
  export async function inspectionWindow() {
    await new Promise(resolve => setTimeout(resolve, 30000));
  }
  register('job', { write, inspectionWindow });
  export { write };
`);
assets.set('/main.js', `
  import './runtime/heap.js';
  import { run, start } from './runtime/browser.js';
  import { heapStats } from './runtime/threads.js';
  import { write, inspectionWindow } from './job.js';
  const args = new URLSearchParams(location.search);
  const status = document.querySelector('#status');
  const profile = document.querySelector('#profile');
  const cycles = Math.min(300, Math.max(1, Number(args.get('rounds') || 300) | 0));
  const repeat = args.get('repeat') === '1';
  await start({ workers: 1 });
  for (let round = 0; round < cycles; round++) {
    await run(write, round * 512, 512, repeat);
    status.textContent = JSON.stringify({ stringsWritten: (round + 1) * 512,
      sharedHeap: heapStats() }, null, 2);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  status.dataset.complete = 'true';
  profile.disabled = false;
  profile.onclick = async () => {
    profile.disabled = true;
    try { await run(inspectionWindow); } finally { profile.disabled = false; }
  };
`);
assets.set('/index.html', `<!doctype html><meta charset="utf-8"><title>ARV worker string retention</title>
  <pre id="status">Starting worker</pre><button id="profile" disabled>Open 30-second inspection window</button>
  <script type="module" src="./main.js"></script>`);

const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const name = path === '/' ? '/index.html' : path;
  if (!assets.has(name)) return response.writeHead(404).end();
  response.writeHead(200, {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(assets.get(name));
});
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
