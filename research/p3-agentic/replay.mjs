import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { observeTool, variants } from './protocol.mjs';

export const chrome = { channel: 'chrome', executablePath: process.env.VOXKERA_CHROME,
  args: ['--enable-blink-features=WebMCP,WebMCPTesting'] };

export async function serveReplay(cases, { discovery = false } = {}) {
  const access = [];
  const toolName = discovery ? `read_observation_${randomBytes(4).toString('hex')}` : observeTool.name;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const [scope, id, mode] = url.pathname.split('/').slice(1);
    const reports = cases.get(id);
    if (!reports || (scope !== 'case' && scope !== 'event')) {
      response.writeHead(404).end();
      return;
    }
    if (scope === 'event' && discovery && request.method === 'POST') {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      try { access.push({ id, event: 'native', ...JSON.parse(raw) }); }
      catch { response.writeHead(400).end(); return; }
      response.writeHead(204).end();
      return;
    }
    if (!['dom', 'dom-json', 'cdp', 'webmcp', 'control'].includes(mode)) {
      response.writeHead(404).end();
      return;
    }
    if (discovery) access.push({ id, event: 'open', mode });
    const payload = (discovery ? mode === 'webmcp' || mode === 'control' : mode === 'dom')
      ? Object.fromEntries(variants.map(window => [window, { overview: reports[window].overview }])) : reports;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      .end(pageHtml({ mode, discovery, reports: payload, nativeReports: mode === 'webmcp' ? reports : null,
        tool: { ...observeTool, name: toolName }, event: `/event/${id}` }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, access, toolName,
    close: () => new Promise(resolve => server.close(resolve)) };
}

function pageHtml(config) {
  const { mode, discovery } = config;
  // The disabled discovery control and DOM arm do not embed hidden reports.
  const data = JSON.stringify(config).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,"><title>Voxkera diagnostic replay</title>
<style>
body{margin:0;background:#17212b;color:#edf2f7;font:16px system-ui}main{max-width:780px;margin:36px auto;padding:0 24px}
button{font:inherit;padding:8px 14px;margin:0 5px 16px 0;background:#253846;color:inherit;border:1px solid #7691a4;border-radius:4px}
button[aria-pressed=true]{background:#d2e7f2;color:#182633}pre{padding:14px;background:#1f303e;white-space:pre-wrap}
</style>
<main><h1>Voxkera diagnostic replay</h1><p>Runtime model batch</p>
${variants.map(window => `<button type="button" data-window="${window}">${window}</button>`).join('')}
<pre id="overview" aria-label="Observation overview"></pre>
${mode === 'dom-json' ? '<pre id="report" aria-label="Operation report"></pre>' : ''}</main>
<script type="module">
const config = ${data};
function read({ window }) {
  if (!Object.hasOwn(config.reports, window)) throw new Error('Unknown window');
  return config.reports[window];
}
function show(window) {
  const value = read({ window });
  document.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(window === button.dataset.window)));
  document.querySelector('#overview').textContent = JSON.stringify(value.overview, null, 2);
  const report = document.querySelector('#report');
  if (report) report.textContent = JSON.stringify(value);
}
document.querySelectorAll('button').forEach(button => button.onclick = () => show(button.dataset.window));
show('incident');
if (config.mode === 'cdp') window.p3Read = read;
if (config.nativeReports && document.modelContext?.registerTool) {
  await document.modelContext.registerTool({ ...config.tool, async execute({ window }) {
    if (!Object.hasOwn(config.nativeReports, window)) return { error: 'invalid_window' };
    const report = config.nativeReports[window];
    ${discovery ? `await fetch(config.event, { method: 'POST', body: JSON.stringify({ window, tool: config.tool.name, operationId: report.operationId }) });` : ''}
    return report;
  } });
}
document.body.dataset.ready = '1';
</script></html>`;
}

export async function openReplay(browser, origin, id, mode) {
  const page = await browser.newPage({ viewport: { width: 800, height: 360 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`${origin}/case/${id}/${mode}`);
    await page.locator('body[data-ready="1"]').waitFor({ state: 'attached', timeout: 8000 });
    const session = await page.context().newCDPSession(page);
    async function evaluate(expression) {
      const { result, exceptionDetails } = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    }
    return {
      async observe(window) {
        assert.ok(variants.includes(window));
        const args = JSON.stringify({ window });
        let report, png;
        if (mode === 'cdp') report = await evaluate(`p3Read(${args})`);
        else if (mode === 'webmcp') report = await evaluate(`(async () => {
          const tool = (await document.modelContext.getTools()).find(tool => tool.name === 'observe_window');
          return JSON.parse(await document.modelContext.executeTool(tool, ${args}));
        })()`);
        else {
          await page.getByRole('button', { name: window, exact: true }).click();
          if (mode === 'dom-json') report = JSON.parse(await page.locator('#report').textContent());
          else {
            report = { overview: JSON.parse(await page.locator('#overview').textContent()) };
            png = await page.screenshot();
          }
        }
        assert.deepEqual(errors, []);
        return { report, png };
      },
      close: () => page.context().close(),
    };
  } catch (error) {
    await page.context().close();
    throw new Error(errors.join('\n') || error.message);
  }
}
