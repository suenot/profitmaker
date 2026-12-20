import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { reactThemesPlugin } from "./vite/themesPlugin.ts";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  test: {
    globals: true,
    environment: 'node',
  },
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    // Palettes and theme presets from the themes catalog (themes.marketmaker.cc).
    reactThemesPlugin({ root: import.meta.dirname }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  define: {
    global: 'globalThis',
    'process.env': {},
  },
  build: {
    rolldownOptions: {
      // Production bundles drop debug logging (#105): the data paths log per
      // ticker, trade, request and chart pan, and with DevTools open that
      // serializes thousands of objects a second. warn and error stay.
      // Vite 8 no longer applies esbuild.pure, so the calls are marked pure
      // for Rolldown's tree-shaking instead (#192).
      treeshake: mode === 'production'
        ? { manualPureFunctions: ['console.log', 'console.debug', 'console.info'] }
        : undefined,
      external: [
        'http-proxy-agent',
        'https-proxy-agent',
        'socks-proxy-agent',
        'ws',
        'crypto',
        'fs',
        'path',
        'url',
        'zlib',
        'stream',
        'buffer',
        'util',
        'querystring',
        'http',
        'https',
        'net',
        'tls',
        'events',
        'assert',
      ],
    },
  },
  optimizeDeps: {
    exclude: ['ccxt'],
    include: ['buffer', 'process'],
  },
}));
