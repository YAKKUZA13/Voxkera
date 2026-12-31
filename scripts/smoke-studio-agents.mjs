// Optional CLI integration test. Each CLI sees only a disposable home, dummy
// credentials and a loopback model. No real model account is needed.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askAgent, studioAI } from '../examples/character/studio-ai.mjs';

const [imagePath, contextPath] = process.argv.slice(2);
const image =
  'data:image/png;base64,' +
  (await readFile(imagePath ?? 'artifacts/studio-map/crop.png')).toString('base64');
const context = contextPath ? JSON.parse(await readFile(contextPath, 'utf8')) : { game: 'Copper Relay' };
const comment = 'StudioTest — Проверь кадр';
const example = context.patchTargets?.recipes?.[0];
const expected = example
  ? JSON.stringify({
      reason: 'Тест цвета',
      patch: {
        kind: 'color',
        character: example.character,
        material: Object.keys(example.palette)[0],
        rgb: [0.9, 0.6, 0.1],
      },
    })
  : 'Studio OK';
const dir = await mkdtemp(join(tmpdir(), 'studio-cli-'));
const path = process.env.PATH;
const received = [];
const model = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (body.includes('data:image/') && body.includes('StudioTest') && body.includes(context.game)) {
    received.push({
      api: req.url,
      edit: body.includes('patchTargets') && body.includes('Верни только JSON'),
      tools: JSON.parse(body).tools?.length ?? 0,
    });
  }
  if (!['/v1/responses', '/v1/chat/completions'].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (data) => res.write('data: ' + JSON.stringify(data) + '\n\n');
  if (req.url === '/v1/responses') {
    send({ type: 'response.created', response: { id: 'resp_1' } });
    send({
      type: 'response.output_item.done',
      output_index: 0,
      item: {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: expected }],
      },
    });
    send({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [] } });
    res.end();
  } else {
    for (const [delta, finish_reason] of [
      [{ role: 'assistant', content: expected }, null],
      [{}, 'stop'],
    ]) {
      send({
        id: 'chatcmpl-a',
        object: 'chat.completion.chunk',
        created: 100000,
        model: 'lab',
        choices: [{ index: 0, delta, finish_reason }],
      });
    }
    res.end('data: [DONE]\n\n');
  }
});
const env = {};
// Fail closed if the adapter ever stops passing the isolated environment to spawn.
process.env.PATH = dir + '/no-system-executables';
const app = createServer(studioAI((input, signal) => askAgent(input, signal, env)));
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
try {
  const url = (await listen(model)) + '/v1';
  const origin = await listen(app);
  // Codex intentionally ignores config.toml. Prepend only the mock provider
  // override to exec, passing all of the adapter's flags to the real binary.
  const wrapper = `#!/bin/sh
test "$1" = exec && test "$HOME" = "$CODEX_HOME" && test "$CODEX_API_KEY" = local-test-only || exit 1
shift
export PATH="$REAL_PATH"
exec codex exec -c 'model_provider="lab"' -c 'model_providers.lab={name="Lab",base_url="${url}",wire_api="responses"}' "$@"
`;
  await writeFile(join(dir, 'codex'), wrapper, { mode: 0o700 });
  await mkdir(join(dir, '.omp', 'agent'), { recursive: true });
  await writeFile(
    join(dir, '.omp', 'agent', 'models.yml'),
    JSON.stringify({
      providers: {
        lab: {
          baseUrl: url,
          api: 'openai-completions',
          apiKey: 'test-only',
          models: [
            {
              id: 'vision',
              name: 'vision',
              input: ['text', 'image'],
              contextWindow: 65536,
              maxTokens: 1000,
            },
          ],
        },
      },
    }),
  );
  Object.assign(env, {
    HOME: dir,
    REAL_PATH: path,
    PATH: dir + ':' + path,
    CODEX_HOME: dir,
    CODEX_API_KEY: 'local-test-only',
    OPENAI_API_KEY: 'local-test-only',
    OPENAI_BASE_URL: url,
    STUDIO_OPENCODE_MODEL: 'lab/vision',
    STUDIO_OMP_MODEL: 'lab/vision',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      provider: {
        lab: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Lab',
          options: { baseURL: url, apiKey: 'local-test-only' },
          models: {
            vision: {
              name: 'vision',
              attachment: true,
              modalities: { input: ['text', 'image'], output: ['text'] },
            },
          },
        },
      },
    }),
  });
  const post = (provider, signal) =>
    fetch(origin + '/api/studio/review', {
      method: 'POST',
      signal,
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, comment, image, context }),
    });
  for (const provider of ['codex', 'opencode', 'omp']) {
    received.length = 0;
    const response = await post(provider);
    const data = await response.json();
    assert.equal(response.status, 200, provider + ' ' + JSON.stringify(data));
    assert.equal(data.answer, expected);
    assert.ok(
      received.every((r) => r.edit === Boolean(context.patchTargets)),
      provider + ' incorrect proposal prompt',
    );
    assert.ok(received.length > 0, provider + ' missing image, comment or game context');
    assert.ok(
      received.every((r) => r.tools === 0),
      provider + ' unexpected tools',
    );
    console.log('PASS', provider, context.game, received);
  }
  env.PATH = dir;
  assert.equal((await post('omp')).status, 503);
  await writeFile(join(dir, 'omp'), '#!/bin/sh\necho "$PWD" > "$HOME/active"\nexec /bin/sleep 10\n', {
    mode: 0o700,
  });
  const controller = new AbortController();
  const stopped = assert.rejects(post('omp', controller.signal), { name: 'AbortError' });
  async function until(check) {
    for (let i = 0; i < 150; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail('CLI startup or cleanup timed out');
  }
  const active = join(dir, 'active');
  await until(() =>
    readFile(active).then(
      () => true,
      () => false,
    ),
  );
  const cwd = (await readFile(active, 'utf8')).trim();
  assert.equal((await post('omp')).status, 429);
  controller.abort();
  await stopped;
  await until(() =>
    readFile(join(cwd, 'region.png')).then(
      () => false,
      (e) => e.code === 'ENOENT',
    ),
  );
  console.log('PASS missing CLI, concurrent request, abort and temporary crop cleanup');
} finally {
  model.close();
  app.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
