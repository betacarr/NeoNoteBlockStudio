import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { availableParallelism } from 'node:os';
import { relative } from 'node:path';
import { normalizePath } from 'vite';

const publicDir = '.local/minecraft-preview-assets';

export default defineConfig({
  base: './',
  publicDir,
  plugins: [react()],
  // Only the renderer is an entry. Generated reports may contain unrelated HTML.
  optimizeDeps: { entries: ['index.html'] },
  server: {
    host: '127.0.0.1', port: 5173, strictPort: false,
    watch: {
      // On Windows, walking past test profiles and packaged apps installs a
      // watcher per file. Keep the public sample directory and source HMR live.
      ignored(file: string) {
        const name = normalizePath(relative(import.meta.dirname, file));
        if (name.startsWith('.local/')) return name !== publicDir && !name.startsWith(`${publicDir}/`);
        return /^(?:\.research|release|dist-electron|coverage|logs|docs\/evidence)(?:\/|$)/.test(name);
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'], environment: 'node',
    // Concurrent worker startup on Windows can starve Git and loopback I/O
    // in the publication and download tests. Keep their normal deadlines.
    ...(process.platform === 'win32' && availableParallelism() > 6 ? { maxWorkers: 6 } : {}),
  },
});
