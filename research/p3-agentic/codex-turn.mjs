import { spawn } from 'node:child_process';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { budget } from './protocol.mjs';

export async function codexTurn({ prompt, model, effort, servers, schema, timeout = budget.ms }) {
  const cwd = await mkdtemp(join(tmpdir(), 'voxkera-p3-blind-'));
  try {
    const args = ['exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral', '--json', '--disable', 'shell_tool',
      '-s', 'read-only', '-m', model, '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
      '-c', `model_reasoning_effort=${JSON.stringify(effort)}`];
    if (schema) args.push('--output-schema', schema);
    for (const [server, config] of Object.entries(servers)) {
      for (const [key, value] of Object.entries({ required: true, default_tools_approval_mode: 'approve', tool_timeout_sec: 35, ...config })) {
        args.push('-c', `mcp_servers.${server}.${key}=${JSON.stringify(value)}`);
      }
    }
    const started = performance.now();
    const cli = process.env.VOXKERA_CODEX ?? (process.platform === 'win32' ? 'codex.exe' : 'codex');
    const child = spawn(cli, [...args, '-'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    const exit = await new Promise(resolve => {
      child.once('error', error => resolve({ error: error.message }));
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    clearTimeout(timer);
    const events = stdout.split('\n').filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const items = events.filter(event => event.type === 'item.completed').map(event => event.item);
    const callItems = items.filter(item => item.type === 'mcp_tool_call');
    const forbidden = items.filter(item => /command|file_change|web_search|collab/.test(item.type)
      || item.type === 'mcp_tool_call' && !Object.hasOwn(servers, item.server)).map(item => item.type);
    const answerText = items.filter(item => item.type === 'agent_message').at(-1)?.text;
    let answer = answerText;
    try { if (schema && answerText) answer = JSON.parse(answerText); } catch { answer = undefined; }
    const usage = events.find(event => event.type === 'turn.completed')?.usage;
    const failures = events.filter(event => ['turn.failed', 'error'].includes(event.type));
    const valid = !timedOut && exit.code === 0 && usage && answer !== undefined && !forbidden.length;
    return { valid: Boolean(valid), ms: performance.now() - started, usage, answer, exit, timedOut, forbidden, failures,
      calls: callItems.map(item => ({ server: item.server, tool: item.tool, arguments: item.arguments, status: item.status,
        ...(schema ? {} : { result: item.result, error: item.error }) })),
      diagnostics: valid ? undefined : stderr.split('\n').slice(-14).join('\n') };
  } finally { await rmdir(cwd).catch(() => {}); }
}
