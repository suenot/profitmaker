/**
 * Child process of buildClient(): vite build with an explicit outDir and an
 * explicit (empty) envDir, with the Vite the client itself depends on (the
 * React and SolidJS clients use different majors).
 *
 *   bun --no-env-file e2e/lib/viteBuild.ts <clientRoot> <outDir> <envDir>
 */

const [root, outDir, envDir] = Bun.argv.slice(2);
if (!root || !outDir || !envDir) {
  throw new Error('usage: viteBuild.ts <clientRoot> <outDir> <envDir>');
}
const { build } = (await import(Bun.resolveSync('vite', root))) as typeof import('vite');
await build({ root, envDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
