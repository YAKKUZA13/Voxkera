import { writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
import { openCase, timed } from './browser.mjs';
import { diagnostics, inspectTool, profileTool, runTool } from './tools.mjs';

const [origin, mode, directory] = process.argv.slice(2);
const tools = mode === 'dom' ? [inspectTool, runTool] : [...diagnostics, profileTool];
const callsPath = join(directory, 'calls.ndjson');
const maxCalls = 4;
let state;
let calls = 0;

async function call({ name, arguments: args = {} }) {
  const index = ++calls;
  try {
    if (index > maxCalls) throw new Error('Tool budget exhausted. Submit the diagnosis now.');
    const tool = tools.find(tool => tool.name === name);
    if (!tool) throw new Error('Unknown tool');
    const { properties, required } = tool.inputSchema;
    if (Object.keys(args).some(key => !Object.hasOwn(properties, key)) ||
        required?.some(key => !properties[key].enum.includes(args[key]))) throw new Error('Invalid tool arguments');
    state ??= await openCase(origin, mode === 'webmcp');
    const invoke = mode === 'webmcp' ? state.native : state.direct;
    const sample = await timed(async () => {
      if (mode === 'dom') {
        const result = name === 'run_case' ? await state.click(args.mode) : await state.dom();
        const screenshot = await state.page.screenshot();
        const file = `view-${index}.png`;
        await writeFile(join(directory, file), screenshot);
        return { result, file, screenshot };
      }
      if (name === 'profile_case') {
        const { result, profile } = await state.profile(invoke, args.mode);
        const file = `cpu-${index}.cpuprofile.gz`;
        await writeFile(join(directory, file), gzipSync(JSON.stringify(profile)));
        return { result, file };
      }
      return { result: await invoke(name, args) };
    });
    const { result, file, screenshot } = sample.result;
    await record({ index, name, args, ms: sample.ms, result, file, imageBytes: screenshot?.length });
    const content = [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }];
    if (screenshot) content.push({ type: 'image', data: screenshot.toString('base64'), mimeType: 'image/png' });
    return { content };
  } catch (error) {
    await record({ index, name, args, error: error.message });
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
}

function record(item) {
  return appendFile(callsPath, `${JSON.stringify(item)}\n`);
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  const message = JSON.parse(line);
  if (!Object.hasOwn(message, 'id')) continue;
  const { id, method, params } = message;
  let result;
  switch (method) {
    case 'initialize':
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'vox14', version: '1.0.0' } };
      break;
    case 'tools/list': result = { tools }; break;
    case 'tools/call': result = await call(params); break;
    case 'ping': result = {}; break;
    default:
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } })}\n`);
      continue;
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}
await state?.browser.close();
