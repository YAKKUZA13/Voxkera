import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';
import { budget, observeTool, variants } from './protocol.mjs';
import { chrome, openReplay } from './replay.mjs';

const [origin, id, mode, directory] = process.argv.slice(2);
let browser, view;
let calls = 0;
const record = row => appendFile(join(directory, 'calls.ndjson'), `${JSON.stringify(row)}\n`);

async function call(params) {
  const index = ++calls;
  const args = params.arguments ?? {};
  const start = performance.now();
  try {
    if (index > budget.calls) throw new Error('Tool budget exhausted');
    if (params.name !== observeTool.name || Object.keys(args).length !== 1 || !variants.includes(args.window)) throw new Error('Invalid window argument');
    browser ??= await chromium.launch(chrome);
    view ??= await openReplay(browser, origin, id, mode);
    const openedAt = performance.now();
    const { report, png } = await view.observe(args.window);
    const body = JSON.stringify(report);
    const filename = png ? `view-${index}.png` : undefined;
    if (filename) await writeFile(join(directory, filename), png);
    await record({ index, window: args.window, viewMs: performance.now() - openedAt, totalMs: performance.now() - start,
      report, bytes: Buffer.byteLength(body), imageBytes: png?.length, filename });
    const content = [{ type: 'text', text: body }];
    if (png) content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
    return { content };
  } catch (error) {
    await record({ index, window: args.window, error: error.message });
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  switch (method) {
    case 'initialize': result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'replay', version: '1' } }; break;
    case 'tools/list': result = { tools: [observeTool] }; break;
    case 'tools/call': result = await call(params); break;
    case 'ping': result = {}; break;
    default:
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } })}\n`);
      continue;
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}
await browser?.close();
