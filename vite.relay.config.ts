import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** The relay of the off-road island as one file that runs with nothing but Node next to it. */
export default defineConfig({
  ssr: { noExternal: true, external: ['bufferutil', 'utf-8-validate'] },
  build: {
    ssr: path('./demos/offroad/online/relay-server.ts'),
    outDir: path('./dist-relay'),
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: { output: { entryFileNames: 'relay.mjs' } },
  },
});
