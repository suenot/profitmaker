/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';

/**
 * The frontend bundle of an SDK 2 module: one ES module whose default export
 * is defineModule(...), with Solid bundled in (the terminal shares no
 * framework with modules), and its stylesheet as dist/frontend/style.css.
 */
export default defineConfig({
  plugins: [solid()],
  build: {
    outDir: 'dist/frontend',
    emptyOutDir: true,
    lib: { entry: 'src/frontend/index.ts', formats: ['es'], fileName: () => 'index.js', cssFileName: 'style' },
  },
  test: { environment: 'jsdom' },
});
