import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { watched } from '../h15/probes.mjs';

export async function openFirefox(driver, binary, artifact) {
  assert.ok(driver && binary, 'Firefox requires --geckodriver and --executable');
  await Promise.all([access(driver), access(binary)]);
  const profiles = join(artifact, 'profiles');
  await mkdir(profiles);
  const child = spawn(driver, ['--host', '127.0.0.1', '--port', '0', '--profile-root', profiles, '--allow-system-access'],
    { windowsHide: true });
  child.stderr.resume();
  let origin;
  let session;
  async function send(path, method, data) {
    const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(35000),
      ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
    const { value } = await response.json();
    assert.ok(response.ok, value?.message ?? `${method} ${path}`);
    return value;
  }
  const close = async () => {
    try { if (session) await send(session, 'DELETE'); } finally { child.kill(); }
  };
  try {
    origin = await watched(new Promise((resolve, reject) => {
      let output = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (origin) return;
        output += chunk;
        const found = output.match(/Listening on (127\.0\.0\.1:[0-9]+)/u);
        if (found) resolve(`http://${found[1]}`);
      });
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`geckodriver exited: ${code}`)));
    }), 'geckodriver', 8000);
    const { sessionId, capabilities } = await send('/session', 'POST', {
      capabilities: { alwaysMatch: { browserName: 'firefox',
        timeouts: { script: 30000, pageLoad: 25000, implicit: 0 },
        'moz:firefoxOptions': { binary, args: ['-headless'] } } },
    });
    session = `/session/${sessionId}`;
    const execute = async (handler, supplied) => {
      const { result, error } = await send(`${session}/execute/async`, 'POST', {
        script: `const {args, done} = {args: arguments[0], done: arguments[arguments.length - 1]};
          Promise.resolve().then(() => (${handler})(...args)).then(result => done({result}), error => done({error: String(error)}));`,
        args: [supplied],
      });
      if (error) throw new Error(error);
      return result;
    };
    const setContext = context => send(`${session}/moz/context`, 'POST', { context });
    return {
      version: capabilities.browserVersion,
      navigate: url => send(`${session}/url`, 'POST', { url }),
      execute,
      async memory(host, minimize, requireWorkers) {
        await setContext('chrome');
        try {
          return await execute((host, minimize, requireWorkers) => new Promise((resolve, reject) => {
            const manager = Components.classes['@mozilla.org/memory-reporter-manager;1']
              .getService(Components.interfaces.nsIMemoryReporterManager);
            const worker = [];
            const processMetrics = [];
            const receive = (process, path, kind, units, amount) => {
              if (path.includes('/workers') && path.includes(host)) worker.push({ process, path, kind, units, amount });
              if (['resident', 'resident-unique', 'heap-allocated', 'heap-committed'].includes(path)) {
                processMetrics.push({ process, path, amount });
              }
            };
            const finish = () => {
              if (!worker.length && requireWorkers) return reject(new Error('Firefox report is missing the test worker'));
              const eligible = new Set(worker.map(row => row.process));
              resolve({ worker, process: processMetrics.filter(row => eligible.has(row.process)) });
            };
            manager.getReportsExtended(receive, null, finish, null, false, minimize, '');
          }), [host, minimize, requireWorkers]);
        } finally { await setContext('content'); }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
