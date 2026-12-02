import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { profiles } from './src/protocol.mjs';

const root = new URL('./', import.meta.url);
const dist = new URL('../h10/dist/', root);
const names = ['h17.html', 'src/h17.mjs', 'src/protocol.mjs', 'src/probe-worker.mjs'];
const digest = data => createHash('sha256').update(data).digest('hex');
const build = JSON.parse(await readFile(new URL('build.json', dist)));
assert.ok(build.arvLowering?.helpers?.F64, 'Build H10 before running H17');
const assets = new Map(await Promise.all(
  Object.entries(build.files)
    .filter(([name]) => name.startsWith('runtime/') ||
      ['src/work.js', 'src/sab.js', 'src/sab-worker.js', 'src/arv.js', 'src/reference.mjs'].includes(name))
    .map(async ([name, info]) => {
      const body = await readFile(new URL(name, dist));
      assert.equal(digest(body), info.sha256, name);
      return [name, body];
    }),
));
const h10Files = Object.fromEntries([...assets.keys()].sort().map(key => [key, build.files[key]]));
for (const name of names) assets.set(name, await readFile(new URL(name, root)));
const buildEvidence = {
  source: '../h10/build.mjs',
  arvLowering: build.arvLowering,
  h10Files,
  h17Files: Object.fromEntries(names.map(name => [name, { sha256: digest(assets.get(name)) }])),
};

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFigAAAAASUVORK5CYII=', 'base64');
const cache = { 'Cache-Control': 'no-store' };

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { origin: 'http://127.0.0.1:' + server.address().port, close: () => server.close() };
}

function headersFor(profile) {
  const { coop, coep, workers } = profiles[profile];
  return {
    ...cache,
    ...(coop && { 'Cross-Origin-Opener-Policy': coop }),
    ...(coep && { 'Cross-Origin-Embedder-Policy': coep }),
    ...(!workers && { 'Content-Security-Policy': "worker-src 'none'" }),
  };
}

export async function serve() {
  const sessions = new Map();
  const resources = await listen((request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    if (!['/no-corp.png', '/with-corp.png'].includes(path)) return response.writeHead(404, cache).end();
    const headers = { ...cache, 'Content-Type': 'image/png' };
    if (path === '/with-corp.png') headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
    response.writeHead(200, headers).end(png);
  });

  let pages;
  try {
    pages = await listen(async (request, response) => {
      const path = new URL(request.url, 'http://127.0.0.1').pathname;
      if (path === '/favicon.ico') return response.writeHead(204, cache).end();
      const [, id, ...segments] = path.split('/');
      const session = sessions.get(id);
      if (!session) return response.writeHead(404, cache).end();
      const name = segments.join('/');
      const headers = headersFor(session.profile);
      session.requests.push({ method: request.method, name });

      if (name === 'report' && request.method === 'POST') {
        try {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          response.writeHead(204, headers).end();
          session.resolve(data);
        } catch (error) {
          response.writeHead(400, headers).end();
          session.reject(error);
        }
        return;
      }

      const body = assets.get(name);
      if (!body) return response.writeHead(404, headers).end();
      response.writeHead(200, {
        ...headers,
        'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
      }).end(body);
    });
  } catch (error) {
    resources.close();
    throw error;
  }

  return {
    buildEvidence,
    session(profile) {
      const id = randomUUID();
      const requests = [];
      const record = Promise.withResolvers();
      sessions.set(id, { profile, requests, ...record });
      const url = new URL(id + '/h17.html', pages.origin);
      url.searchParams.set('resources', resources.origin);
      return {
        url: url.href,
        headers: headersFor(profile),
        requests,
        result: record.promise,
        close: () => sessions.delete(id),
      };
    },
    close() {
      pages.close();
      resources.close();
    },
  };
}
