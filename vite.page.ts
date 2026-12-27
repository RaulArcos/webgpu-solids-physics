import { fileURLToPath } from 'node:url';
import type { UserConfig } from 'vite';
import demos from './vite.demos.config';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** A demo by itself, as a folder of another website with a link back to it. */
export const page = (name: string): UserConfig => ({
  ...demos,
  root: path(`./demos/${name}`),
  build: { outDir: path(`./dist-${name}`), emptyOutDir: true },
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
