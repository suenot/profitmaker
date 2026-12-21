import { defineConfig } from 'vite';

/**
 * The frontend bundle of an SDK 2 module: one ES module whose default export is
 * defineModule(...), with everything it uses bundled in (the terminal shares
 * no framework with modules), and its stylesheet as dist/frontend/style.css.
 * For Solid 2 widgets, add the @solidjs/vite-plugin plugin.
 */
export default defineConfig({
  build: {
    outDir: 'dist/frontend',
    emptyOutDir: true,
    lib: { entry: 'src/frontend/index.ts', formats: ['es'], fileName: () => 'index.js', cssFileName: 'style' },
  },
});
