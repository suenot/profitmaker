/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { themesCatalog } from './vite/themesPlugin.ts';
// The terminal's release is the root package version (one version source).
// The config reads it at build time; only the string goes into the bundle.
import rootPackage from '../../package.json' with { type: 'json' };

export default defineConfig({
  plugins: [solid(), tailwindcss(), themesCatalog({ root: new URL('.', import.meta.url).pathname })],
  define: { __PM_VERSION__: JSON.stringify(rootPackage.version) },
  // 5173 is in the server's default dev origins (CORS); the React client keeps 8080.
  server: { port: 5173 },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
