import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { replayRelay } from '../h27/relay.mjs';

const root = resolve('examples/asset-game');
const source = readFileSync(resolve(root, 'public/assets/studio-owl.json'));
const sourceHash = createHash('sha256').update(source).digest('hex');
const server = await preview({
  root, configFile: false, logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0, headers: {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
});
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11'] });
try {
  const result = await replayRelay(browser, `http://127.0.0.1:${server.httpServer.address().port}`, {
    viewport: { width: 1280, height: 800 }, sourceHash,
    frameStats(values) {
      const sorted = values.toSorted((a, b) => a - b);
      return { samples: values.length, p95: sorted[Math.ceil(sorted.length * .95) - 1] };
    },
    characterRendering: 'instance',
  });
  writeFileSync(process.argv[2] ?? 'artifacts/stage-i/relay.json', JSON.stringify(result, null, 2));
  console.log(result.metrics);
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
