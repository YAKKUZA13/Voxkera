import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import { diagnostics } from './tools.mjs';

export const launchArgs = ['--enable-blink-features=WebMCP,WebMCPTesting', '--disable-background-timer-throttling'];
export const viewport = { width: 800, height: 630 };

export async function openCase(origin, webmcp) {
  const browser = await chromium.launch({
    channel: 'chrome', executablePath: process.env.VOX14_CHROME, args: launchArgs,
  });
  try {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeBinding('sendBenchmarkInput', () => page.keyboard.press('KeyD'));
    await page.goto(`${origin}/?webmcp=${Number(webmcp)}`, { waitUntil: 'domcontentloaded' });
    await page.locator('#result').filter({ hasText: /^Ready$/ }).waitFor({ timeout: 12_000 })
      .catch(error => { throw new Error(errors.join('\n') || error.message); });
    const cdp = await page.context().newCDPSession(page);
    async function evaluate(expression) {
      const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      assert.deepEqual(errors, []);
      return result.value;
    }
    async function direct(name, args) {
      return evaluate(`benchmark[${JSON.stringify(name)}](${JSON.stringify(args)})`);
    }
    async function native(name, args) {
      return evaluate(`(async () => {
        const context = document.modelContext;
        const tool = (await context.getTools()).find(tool => tool.name === ${JSON.stringify(name)});
        if (!tool) throw new Error('Registered tool missing');
        return JSON.parse(await context.executeTool(tool, ${JSON.stringify(args)}));
      })()`);
    }
    if (webmcp) {
      const registered = await evaluate(`(async () => (await document.modelContext.getTools()).map(tool => ({
        name: tool.name, description: tool.description, inputSchema: tool.inputSchema,
      })))()`);
      assert.deepEqual(registered.sort((a, b) => a.name.localeCompare(b.name)), diagnostics.map(({ name, description, inputSchema }) => ({
        name, description, inputSchema,
      })).sort((a, b) => a.name.localeCompare(b.name)));
    }

    async function dom() {
      return page.locator('main').ariaSnapshot();
    }
    async function click(mode) {
      assert.ok(['unique', 'shared'].includes(mode));
      await page.locator(`#${mode}`).click();
      await page.locator('#result').filter({ hasText: /models rendered|Error:/ }).waitFor({ timeout: 25_000 });
      assert.match(await page.locator('#result').innerText(), new RegExp(`^${mode}: 16 models rendered`));
      assert.deepEqual(errors, []);
      return dom();
    }

    async function profile(invoke, mode) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
      await cdp.send('Profiler.start');
      let profile;
      try {
        await invoke('run_case', { mode });
      } finally {
        ({ profile } = await cdp.send('Profiler.stop'));
        await cdp.send('Profiler.disable');
      }
      const report = attribute(profile);
      await evaluate(`benchmark.setCpuReport(${JSON.stringify(report)})`);
      return { result: await invoke('read_case', { section: 'cpu' }), profile };
    }
    return { browser, page, direct, native, evaluate, dom, click, profile };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

function attribute(profile) {
  const frames = new Map(profile.nodes.map(node => [node.id, { name: node.callFrame.functionName, parent: undefined }]));
  for (const node of profile.nodes) {
    for (const id of node.children ?? []) frames.get(id).parent = node.id;
  }
  const tracked = ['runCase', 'prepareTemplates', 'createCharacterAssetTemplate', 'computeGreedyGeometry', 'structuredClone'];
  const inclusiveSamples = Object.fromEntries(tracked.map(name => [name, 0]));
  const leaves = new Map();
  for (const id of profile.samples) {
    const stack = new Set();
    for (let cursor = id; cursor !== undefined; cursor = frames.get(cursor).parent) stack.add(frames.get(cursor).name);
    if (!stack.has('runCase')) continue;
    for (const name of tracked) if (stack.has(name)) inclusiveSamples[name]++;
    const leaf = frames.get(id).name || '(anonymous)';
    leaves.set(leaf, (leaves.get(leaf) ?? 0) + 1);
  }
  return {
    rendererMainThreadSamples: profile.samples.length, inclusiveSamples,
    topBatchLeaves: [...leaves].sort((a, b) => b[1] - a[1]).slice(0, 8),
  };
}

export async function timed(action) {
  const start = performance.now();
  const result = await action();
  return { ms: performance.now() - start, result };
}
