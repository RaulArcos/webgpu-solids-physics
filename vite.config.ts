import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = fileURLToPath(new URL('./src/index.ts', import.meta.url));

/** Library build and tests. The demo site has its own config. */
export default defineConfig({
  // Lets tests run the machines of the demos.
  resolve: { alias: { 'webgpu-solids-physics': src } },
  build: {
    lib: {
      entry: { index: 'src/index.ts', element: 'src/element.ts', water: 'src/water.ts' },
      formats: ['es'],
    },
    sourcemap: true,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
