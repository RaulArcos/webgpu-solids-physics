import { readdirSync } from 'node:fs';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { attachRelay } from './demos/lake/online/relay.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** Every folder in demos/ that has an index.html becomes a page. */
const pages = readdirSync(path('./demos'), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('index.html'))
  .map((file) => path(`./demos/${file}`));

/** Lets people meet at the lake on the dev server, without starting anything else. */
const relay: Plugin = {
  name: 'lake-relay',
  configureServer: ({ httpServer }) => {
    if (httpServer) attachRelay(httpServer as Server);
  },
};

export default defineConfig({
  root: path('./demos'),
  base: './',
  plugins: [relay],
  resolve: {
    // Demos import the package by name, exactly as a consumer would.
    alias: [
      { find: 'webgpu-solids-physics/element', replacement: path('./src/element.ts') },
      { find: 'webgpu-solids-physics/water', replacement: path('./src/water.ts') },
      { find: 'webgpu-solids-physics', replacement: path('./src/index.ts') },
    ],
  },
  // Packed again under the same version while both engines change, which the cache would not notice.
  optimizeDeps: { exclude: ['webgpu-water-physics'] },
  build: {
    outDir: path('./dist-demos'),
    emptyOutDir: true,
    rollupOptions: { input: pages },
  },
  server: { port: 5299, strictPort: true },
});
