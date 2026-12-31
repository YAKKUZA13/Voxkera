import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const limit = 2_500_000;

async function askCodex({ comment, context, crop }, signal) {
  const cwd = await mkdtemp(join(tmpdir(), 'voxkera-review-'));
  try {
    await writeFile(join(cwd, 'region.png'), crop);
    const prompt = [
      'Ты помогаешь дизайнеру 3D-сцены Voxkera. Ответь на комментарий к выделенному фрагменту.',
      'Дай краткую конкретную рекомендацию с привязкой к объектам и координатам, на языке комментария.',
      'Только анализ изображения и данных. Не вызывай инструменты, не меняй файлы, не утверждай, что применил изменения.',
      JSON.stringify({ comment, context }),
    ].join('\n');
    await new Promise((resolve, reject) => {
      const child = spawn('codex', ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
        '--sandbox', 'read-only', '--disable', 'shell_tool', '--no-subagents', '--web-search', 'disabled',
        '-i', 'region.png', '-o', 'answer.txt', '-'], {
        cwd, windowsHide: true, signal, timeout: 120_000, stdio: ['pipe', 'ignore', 'ignore'],
      });
      child.once('error', reject);
      child.stdin.on('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('Codex failed')));
      child.stdin.end(prompt);
    });
    const answer = (await readFile(join(cwd, 'answer.txt'), 'utf8')).trim();
    if (!answer) throw new Error('Empty answer');
    return answer;
  } finally {
    await rm(cwd, { force: true, recursive: true, maxRetries: 3 });
  }
}

// Only the local Studio origin may start an inference. No provider credentials in the client.
export function studioAI(infer = askCodex) {
  let busy = false;
  return async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    const host = req.headers.host;
    if (req.method !== 'POST' || !['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
      || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
      || req.headers.origin !== `http${req.socket.encrypted ? 's' : ''}://${host}`
      || req.headers['content-type'] !== 'application/json') return reply(403, {});
    if (busy) return reply(429, { error: 'Codex уже обрабатывает запрос. Попробуйте чуть позже.' });
    let input;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > limit) return reply(413, { error: 'Уменьшите область выделения.' });
        chunks.push(chunk);
      }
      const { comment, context, image } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (typeof comment !== 'string' || !comment.trim() || comment.length > 2000 ||
        !context || JSON.stringify(context).length > 32_000 || typeof image !== 'string' ||
        !image.startsWith('data:image/png;base64,iVBORw0KGgo')) throw new Error();
      input = { comment, context, crop: Buffer.from(image.slice(22), 'base64') };
    } catch { return reply(400, { error: 'Не удалось прочитать выделение. Выделите область заново.' }); }
    if (busy) return reply(429, { error: 'Дождитесь ответа на предыдущий запрос.' });
    busy = true;
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      reply(200, { answer: await infer(input, controller.signal) });
    } catch {
      if (!res.destroyed) reply(502, { error: 'Нет ответа от Codex. Проверьте установку CLI и вход через codex login.' });
    } finally { busy = false; }
  };
}
