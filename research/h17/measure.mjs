import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, version } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium, firefox, webkit } from '../h10/node_modules/playwright/index.mjs';
import { startGecko } from './firefox-driver.mjs';
import { serve } from './server.mjs';
import { cases, profiles } from './src/protocol.mjs';
import { summarize } from './verify.mjs';

const args = process.argv.slice(2);
const option = (key, fallback) => args.find(value => value.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const tag = option('tag', 'h17');
assert.match(tag, /^[a-z0-9][a-z0-9-]*$/u);
const selectedProfiles = option('profiles', Object.keys(profiles).join(',')).split(',');
assert.ok(selectedProfiles.every(profile => Object.hasOwn(profiles, profile)));
const output = new URL(`./artifacts/${tag}/`, import.meta.url);
await mkdir(new URL('./artifacts/', import.meta.url), { recursive: true });
await mkdir(output);

const adapters = {
  edge: { type: chromium, options: { channel: 'msedge' } },
  'playwright-firefox': { type: firefox, options: {} },
  'playwright-webkit': { type: webkit, options: {} },
  firefox: { binary: option('firefox', null), driver: option('geckodriver', null) },
  'windows-webview2': { executable: option('webview2', null) },
};

const requested = option('browsers', Object.keys(adapters).join(',')).split(',');
assert.ok(requested.every(id => Object.hasOwn(adapters, id)));
const localProfiles = new URL('./profiles/', output);
await mkdir(localProfiles);
const server = await serve();
const withDeadline = async (promise, id) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${id}`)), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const errorData = error => ({ name: error.name, message: error.message });

async function usePlaywright(browser, session) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(errorData(error)));
    const response = await page.goto(session.url, { timeout: 10000 });
    assert.ok(response?.ok(), 'Navigation to H17 did not return 200');
    const headers = await response.allHeaders();
    for (const [name, value] of Object.entries(session.headers)) assert.equal(headers[name.toLowerCase()], value);
    await page.waitForSelector('#status[data-complete=true]', { timeout: 10000 });
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
}

async function useHost(id, executable, session, profile) {
  const directory = new URL(`${id}-${profile}/`, localProfiles);
  await mkdir(directory);
  const child = spawn(executable, [session.url, fileURLToPath(directory)], { windowsHide: true });
  const errors = [];
  let stdout = '';
  child.stderr.setEncoding('utf8').on('data', data => errors.push(data));
  child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
  try {
    const exited = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error(`Host exited (${code}): ${errors.join('').trim()}`)));
    });
    await withDeadline(Promise.all([session.result, exited]), id + ' host');
    return stdout.trim();
  } finally {
    child.kill();
  }
}

async function measure(id, adapter) {
  let browser;
  let gecko;
  try {
    if (adapter.type) {
      browser = await adapter.type.launch({ headless: true, timeout: 15000, ...adapter.options });
    } else if (id === 'firefox') {
      if (!adapter.binary || !adapter.driver) {
        return { id, status: 'not-run', error: { message: 'Stock Firefox and geckodriver paths were not supplied.' } };
      }
      gecko = await startGecko(adapter.driver, adapter.binary, fileURLToPath(localProfiles));
    } else {
      if (!adapter.executable) return { id, status: 'not-run', error: { message: 'A WebView2 host executable was not supplied.' } };
      await access(adapter.executable);
    }
  } catch (error) {
    return { id, status: 'not-run', error: errorData(error) };
  }

  const rows = [];
  let productVersion = browser?.version();
  try {
    for (const profile of selectedProfiles) {
      const session = server.session(profile);
      try {
        if (browser) await usePlaywright(browser, session);
        else if (gecko) productVersion = await gecko.navigate(session.url, () => withDeadline(session.result, id + '/' + profile));
        else productVersion = await useHost(id, adapter.executable, session, profile);
        const report = await withDeadline(session.result, `${id}/${profile}`);
        rows.push({ profile, status: 'measured', headers: session.headers, requests: session.requests, report });
      } catch (error) {
        rows.push({ profile, status: 'failed', headers: session.headers, requests: session.requests, error: errorData(error) });
      } finally {
        session.close();
      }
    }
  } finally {
    await browser?.close();
    gecko?.close();
  }
  return { id, status: 'launched', version: productVersion, rows };
}

const browsers = [];
const startedAt = new Date().toISOString();
console.log(`H17 started ${startedAt}`);
try {
  for (const id of requested) {
    const browserStartedAt = new Date().toISOString();
    console.log(`Starting ${id} ${browserStartedAt}`);
    const measurement = await measure(id, adapters[id]);
    browsers.push({ ...measurement, startedAt: browserStartedAt, finishedAt: new Date().toISOString() });
  }
} finally {
  server.close();
}
const finishedAt = new Date().toISOString();

const archive = {
  environment: {
    os: version(), arch: arch(), platform: platform(), release: release(),
    hostCpu: cpus()[0]?.model, node: process.version, startedAt, finishedAt,
  },
  cases,
  profiles: selectedProfiles,
  browsers,
};
const write = (name, data) => writeFile(new URL(name, output), JSON.stringify(data, null, 2) + '\n');
const summary = summarize(archive);
await write('build.json', server.buildEvidence);
await writeFile(new URL('trials.json.gz', output), gzipSync(JSON.stringify(archive)));
await write('summary.json', summary);
console.log(summary.counts);
for (const row of summary.rows) {
  console.log([row.browser, row.profile, row.status, row.detail].filter(Boolean).join(' '));
}
process.exitCode = Number(summary.counts.failed > 0);
