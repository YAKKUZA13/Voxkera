import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

export const research = fileURLToPath(new URL('.', import.meta.url));

export async function startSite() {
  const config = {
    root: research,
    configFile: false,
    logLevel: 'error',
    build: { target: 'chrome149', minify: false },
    preview: { host: '127.0.0.1', port: 0 },
  };
  await build(config);
  const server = await preview(config);
  return {
    origin: `http://127.0.0.1:${server.httpServer.address().port}`,
    close: () => new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve())),
  };
}
