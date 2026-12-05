import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';

export async function startGecko(executable, binary, profileRoot) {
  await access(executable);
  await access(binary);
  const process = spawn(executable, ['--host', '127.0.0.1', '--port', '0', '--profile-root', profileRoot],
    { windowsHide: true });
  let origin;
  try {
    origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('geckodriver did not start')), 8000);
      process.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      process.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`geckodriver exited (${code})`));
      });
      let log = '';
      process.stdout.setEncoding('utf8').on('data', data => {
        if (origin) return;
        log += data;
        const listener = log.match(/Listening on (127\.0\.0\.1:[0-9]+)/u);
        if (!listener) return;
        clearTimeout(timer);
        resolve('http://' + listener[1]);
      });
      process.stderr.resume();
    });
  } catch (error) {
    process.kill();
    throw error;
  }

  async function command(path, method, data) {
    const response = await fetch(origin + path, {
      method,
      signal: AbortSignal.timeout(15000),
      ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    });
    const { value } = await response.json();
    assert.ok(response.ok, value?.message ?? `WebDriver command failed: ${method} ${path}`);
    return value;
  }

  return {
    async navigate(url, report) {
      const { sessionId, capabilities } = await command('/session', 'POST', {
        capabilities: {
          alwaysMatch: { browserName: 'firefox', 'moz:firefoxOptions': { binary, args: ['-headless'] } },
        },
      });
      const session = '/session/' + sessionId;
      try {
        await command(session + '/url', 'POST', { url });
        await report();
        return capabilities.browserVersion;
      } finally {
        await command(session, 'DELETE');
      }
    },
    close: () => process.kill(),
  };
}
