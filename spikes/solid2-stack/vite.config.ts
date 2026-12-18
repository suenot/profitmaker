/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';

// The spike imports the window rules straight from the monorepo package.
const wmCore = decodeURIComponent(new URL('../../packages/wm-core/src/index.ts', import.meta.url).pathname);

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  resolve: { alias: { '@profitmaker/wm-core': wmCore } },
  test: { environment: 'jsdom' },
});
