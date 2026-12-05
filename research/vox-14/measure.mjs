import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile, readFile, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { startSite, research } from './site.mjs';
import { calibrate } from './calibrate.mjs';
import { launchArgs, viewport } from './browser.mjs';

const tag = process.argv[2];
const phase = process.argv[3] ?? 'all';
assert.match(tag ?? '', /^[a-z0-9][a-z0-9-]*$/, 'Provide a new result tag');
assert.ok(['all', 'reference', 'agents'].includes(phase), 'Choose all, reference, or agents');
const directory = join(research, 'results', tag);
const model = process.env.VOX14_MODEL ?? 'gpt-6.2-sol';
const codex = process.env.VOX14_CODEX ?? (process.platform === 'win32' ? 'codex.exe' : 'codex');
const timeout = 120_000;
const orders = [['dom', 'js', 'webmcp'], ['js', 'webmcp', 'dom'], ['webmcp', 'dom', 'js']];
const prompt = await readFile(join(research, 'diagnosis.txt'), 'utf8');
const blindCwd = await mkdtemp(join(tmpdir(), 'vox14-model-'));
const output = (file, value) => writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
await mkdir(join(research, 'results'), { recursive: true });
if (phase !== 'agents') await mkdir(directory);
if (phase === 'agents') await readFile(join(directory, 'reference.json'));
const site = await startSite();
try {
  if (phase !== 'agents') {
    const reference = await calibrate(site.origin, directory);
    await output(join(directory, 'reference.json'), { ...reference, node: process.version, launchArgs, viewport });
    console.log(`Reference captured on Chrome ${reference.browser}`);
  }
  if (phase !== 'reference') {
    for (const [index, order] of orders.entries()) {
      for (const mode of order) {
        const trial = join(directory, `${index + 1}-${mode}`);
        await mkdir(trial);
        const result = await diagnose(mode, trial);
        await output(join(trial, 'turn.json'), result);
        console.log(`${index + 1} ${mode}: ${result.status}, ${Math.round(result.ms)} ms, ${result.usage?.input_tokens ?? '?'} input tokens`);
      }
    }
  }
} finally {
  await site.close();
}

async function diagnose(mode, trial) {
  const toml = JSON.stringify;
  const args = [
    'exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral', '--json', '--disable', 'shell_tool',
    '-s', 'read-only', '-m', model, '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
    '-c', 'model_reasoning_effort="low"', '-c', `mcp_servers.vox14.command=${toml(process.execPath)}`,
    '-c', `mcp_servers.vox14.args=${toml([join(research, 'tool-server.mjs'), site.origin, mode, trial])}`,
    '-c', 'mcp_servers.vox14.default_tools_approval_mode="approve"',
    '-c', 'mcp_servers.vox14.required=true', '-c', 'mcp_servers.vox14.tool_timeout_sec=45', '-',
  ];
  const started = performance.now();
  const child = spawn(codex, args, { cwd: blindCwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
  const termination = await new Promise(resolve => {
    child.once('error', error => resolve({ error: error.message }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  const events = stdout.split('\n').filter(Boolean).map(line => JSON.parse(line));
  const completed = events.filter(event => event.type === 'item.completed').map(event => event.item);
  const unexpected = completed.filter(item => /command|file_change|web_search|collab/.test(item.type)
    || item.type === 'mcp_tool_call' && item.server !== 'vox14');
  const messages = completed.filter(item => item.type === 'agent_message').map(item => item.text);
  const failures = events.filter(event => event.type === 'turn.failed' || event.type === 'error');
  const usage = events.find(event => event.type === 'turn.completed')?.usage;
  const diagnosis = messages.at(-1);
  const toolEvents = completed.filter(item => item.type === 'mcp_tool_call');
  const calls = await readFile(join(trial, 'calls.ndjson'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const servedCalls = calls.split('\n').filter(Boolean).map(line => JSON.parse(line));
  const status = !timedOut && termination.code === 0 && usage && diagnosis && !unexpected.length
    && servedCalls.length > 0 && servedCalls.length <= 4 && servedCalls.length === toolEvents.length ? 'complete' : 'invalid';
  return {
    status, mode, model, reasoningEffort: 'low', ms: performance.now() - started,
    termination, timedOut, usage, diagnosis, toolCalls: toolEvents.length, servedCalls: servedCalls.length, unexpected, failures,
    codexDiagnostics: status === 'invalid' ? stderr.split('\n').slice(-14).join('\n') : undefined,
  };
}
