/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { bootPlugin } from './vite/bootPlugin.ts';
import { themesCatalog } from './vite/themesPlugin.ts';
// The terminal's release is the root package version (one version source).
// The config reads it at build time; only the string goes into the bundle.
import rootPackage from '../../package.json' with { type: 'json' };

export default defineConfig({
  plugins: [solid(), tailwindcss(), themesCatalog({ root: new URL('.', import.meta.url).pathname }), bootPlugin(new URL('.', import.meta.url).pathname)],
  build: {
    rolldownOptions: {
      output: {
        // What the first screen needs comes in one file: seventy small ones load in a chain.
        codeSplitting: { groups: [{ name: 'boot', tags: ['$initial'], test: /\.[cm]?[jt]sx?$/ }] },
      },
    },
  },
  define: { __PM_VERSION__: JSON.stringify(rootPackage.version) },
  // 5173 is in the server's default dev origins (CORS).
  server: { port: 5173 },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
