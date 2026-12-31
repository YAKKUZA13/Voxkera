import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { studioAI } from './studio-ai.mjs';

const cwd = fileURLToPath(new URL('.', import.meta.url));
function git(args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

export default defineConfig({
  plugins: [{
    name: 'voxkera-studio-ai',
    configureServer(server) { server.middlewares.use('/api/studio/review', studioAI()); },
    configurePreviewServer(server) { server.middlewares.use('/api/studio/review', studioAI()); },
  }, {
    name: 'voxkera-model-diagnostics-revision',
    config() {
      // Vite has already removed its temporary bundled config at this point.
      const commit = git(['rev-parse', 'HEAD']);
      const status = git(['status', '--porcelain']);
      return { define: {
        __VOXKERA_MODEL_DIAGNOSTICS_REVISION__: JSON.stringify(commit && status !== undefined ? { commit, dirty: Boolean(status) } : null),
      } };
    },
  }],
});
