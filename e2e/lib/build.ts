/**
 * The web client under test, built the way production builds it (vite build,
 * mode production), with one difference: the only VITE_* variable it sees is
 * the auth stub's URL (none for a local install, whose page does not sign in). The build runs as a child with an empty envDir, so no
 * .env file of the repo is read, and with a minimal process env, because Vite
 * also takes VITE_* variables from the environment.
 *
 * `react` is the React client (packages/client), `web` the SolidJS client
 * (packages/web) that replaces it (#196).
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BUN, baseEnv, run } from './proc';

export type Client = 'react' | 'web';

export const CLIENT_DIRS: Record<Client, string> = { react: 'packages/client', web: 'packages/web' };

export async function buildClient(opts: { repo: string; root: string; authUrl?: string; client: Client; signal?: AbortSignal }): Promise<string> {
  const clientDir = join(opts.repo, CLIENT_DIRS[opts.client]);
  const outDir = join(opts.root, 'client-dist');
  const envDir = join(opts.root, 'empty-env-dir');
  mkdirSync(envDir, { recursive: true });
  await run([BUN, '--no-env-file', join(import.meta.dir, 'viteBuild.ts'), clientDir, outDir, envDir], {
    cwd: clientDir,
    env: { ...baseEnv(), ...(opts.authUrl ? { VITE_AUTH_URL: opts.authUrl } : {}) },
    label: `${opts.client} client build`,
    signal: opts.signal,
  });
  return outDir;
}
