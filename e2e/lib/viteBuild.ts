/**
 * Child process of buildClient(): vite build with an explicit outDir and an
 * explicit (empty) envDir.
 *
 *   bun --no-env-file e2e/lib/viteBuild.ts <clientRoot> <outDir> <envDir>
 */

import { build } from 'vite';

const [root, outDir, envDir] = Bun.argv.slice(2);
if (!root || !outDir || !envDir) {
  throw new Error('usage: viteBuild.ts <clientRoot> <outDir> <envDir>');
}
await build({ root, envDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
