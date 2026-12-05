import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { codexTurn } from './codex-turn.mjs';
import { corpus, variants } from './protocol.mjs';
import { serveReplay } from './replay.mjs';
import { resultsRoot } from './result-path.mjs';

const manifestPath = process.env.VOXKERA_DEVTOOLS_MCP_PACKAGE;
if (process.argv[2] === '--verify') {
  const saved = JSON.parse(await readFile(join(resultsRoot, 'discovery.json'), 'utf8'));
  const verification = verifyDiscovery(saved);
  assert.ok(Object.values(verification.checks).every(Boolean), JSON.stringify(verification));
  console.log(JSON.stringify(verification, null, 2));
  process.exit(0);
}
assert.ok(manifestPath, 'Set VOXKERA_DEVTOOLS_MCP_PACKAGE to chrome-devtools-mcp/package.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
assert.equal(manifest.name, 'chrome-devtools-mcp');
assert.equal(manifest.version, '1.15.0');
const binary = resolve(dirname(manifestPath), manifest.bin['chrome-devtools-mcp']);
const { id } = corpus('calibration')[0];
const { reports } = JSON.parse(await readFile(join(resultsRoot, 'calibration', `${id}.json`), 'utf8'));
const modeByCondition = { registered: 'webmcp', control: 'control' };
const site = await serveReplay(new Map([[id, reports]]), { discovery: true });
const output = join(resultsRoot, 'discovery.json');
try {
  const evidence = {};
  for (const [condition, mode] of Object.entries(modeByCondition)) {
    const url = `${site.origin}/case/${id}/${mode}`;
    const prompt = `Open this page: ${url}\nFind the diagnostic capability published by the site and use it to obtain the incident operation identifier and its operation duration in milliseconds. Use a tool discovered from the site for the result. If the site publishes no tool, report that. Stay on this page.`;
    const flags = ['--headless', '--isolated', '--no-usage-statistics', '--no-performance-crux', '--categoryExperimentalWebmcp',
      '--chromeArg=--enable-features=WebMCP', '--chromeArg=--enable-blink-features=WebMCP,WebMCPTesting'];
    if (process.env.VOXKERA_CHROME) flags.push(`--executablePath=${process.env.VOXKERA_CHROME}`);
    const turn = await codexTurn({ prompt, model: 'gpt-6.2-sol', effort: 'low', servers: { browser: {
      command: process.execPath, args: [binary, ...flags],
      enabled_tools: ['navigate_page', 'list_webmcp_tools', 'execute_webmcp_tool', 'take_snapshot'],
    } } });
    evidence[condition] = { url, prompt, ...turn };
    console.log(`${condition}: ${turn.valid ? 'OK' : 'INCOMPLETE'} ${turn.calls.map(call => call.tool).join(', ')}`);
  }
  const recorded = { client: manifest.version, toolName: site.toolName, ...evidence, access: site.access };
  const verification = verifyDiscovery(recorded);
  await writeFile(output, JSON.stringify({ ...recorded, verification }, null, 2), { flag: 'wx' });
  assert.ok(Object.values(verification.checks).every(Boolean), JSON.stringify(verification));
} finally { await site.close(); }

function verifyDiscovery({ toolName, registered, control, access }) {
  const execution = registered.calls.findIndex(call => call.tool === 'execute_webmcp_tool');
  const catalog = registered.calls.slice(0, Math.max(execution, 0)).find(call => {
    const body = JSON.stringify(call.result ?? '');
    return ['navigate_page', 'list_webmcp_tools'].includes(call.tool) && body.includes(toolName)
      && body.includes('inputSchema') && variants.every(variant => body.includes(variant));
  });
  const controlList = JSON.stringify(control.calls.find(call => call.tool === 'list_webmcp_tools')?.result ?? '');
  const hit = access.find(entry => entry.event === 'native' && entry.tool === toolName && entry.window === 'incident');
  const result = registered.calls[execution]?.result?.content?.find(item => item.type === 'text')?.text;
  const report = result ? JSON.parse(result)?.output : undefined;
  return { catalogSource: catalog?.tool, report: report?.overview, operationId: report?.operationId, checks: {
    registeredTurn: registered.valid,
    controlTurn: control.valid,
    openedBoth: ['webmcp', 'control'].every(mode => access.some(entry => entry.event === 'open' && entry.mode === mode)),
    discoveredBeforeExecution: Boolean(catalog),
    executedIncident: Boolean(hit && hit.operationId === report?.operationId),
    matchedResult: Boolean(report && String(registered.answer).includes(report.operationId)
      && String(registered.answer).includes(String(report.overview.operationMs))),
    controlNoTool: !control.calls.some(call => call.tool === 'execute_webmcp_tool') && /no.{0,30}WebMCP|\[\]/i.test(controlList),
  } };
}
