import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import demos from './vite.demos.config';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** The coast by itself, as a folder of another website with a link back to it. */
export default defineConfig({
  ...demos,
  root: path('./demos/coast'),
  build: { outDir: path('./dist-coast'), emptyOutDir: true },
  plugins: [
    {
      name: 'link-home',
      transformIndexHtml: () => [
        {
          tag: 'a',
          attrs: { class: 'home', href: '../', 'data-text': 'home' },
          children: '← Raúl Arcos',
          injectTo: 'body',
        },
      ],
    },
  ],
});
