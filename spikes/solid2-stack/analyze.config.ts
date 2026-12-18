import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

// One chunk per npm package, to read each package's share of the bundle.
const pkgOf = (id: string): string | null => {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id);
  return m?.[1] ? 'pkg-' + m[1].replace('@', '').replace('/', '__') : null;
};

export default mergeConfig(
  base,
  defineConfig({
    build: {
      outDir: 'dist-analyze',
      rolldownOptions: { output: { codeSplitting: { includeDependenciesRecursively: false, groups: [{ name: (id: string) => pkgOf(id), test: /node_modules/ }] } } },
    },
  }),
);
