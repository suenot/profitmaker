/**
 * The server under test. With CONTRACT_URL the suite talks to a server that
 * already runs; else it starts one: CONTRACT_SERVER_CMD, or the Bun server of
 * this repo from source. A started server gets its whole environment here: demo
 * mode, a fresh SQLite file, the E2E auth stub and no way to the internet.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startAuthStub, type AuthStub } from '../../../e2e/lib/authStub';
import { startBlockingProxy } from '../../../e2e/lib/blockingProxy';
import { freePort } from '../../../e2e/lib/ports';
import { BUN, baseEnv, spawnLogged, stopChild } from '../../../e2e/lib/proc';

const REPO = resolve(import.meta.dir, '../../..');
const START_TIMEOUT_MS = 60_000;

export interface Target {
  url: string;
  /** API_TOKEN of the server: an agent or a script; it may read and write, never trade. */
  apiToken: string;
  /** Sign-in tokens of two people; each has a paper account of their own. */
  alice: string;
  bob: string;
  /** Sign-in token of a person with the admin role; null when the suite did not start the server. */
  admin: string | null;
  /** Process id of the server; null when the suite did not start it. */
  pid: number | null;
  stop(): Promise<void>;
}

export type TargetMode = 'selfhost' | 'local';

/** True when the suite starts the server itself, so it may choose the mode and use up limits. */
export const STARTS_SERVER = !Bun.env.CONTRACT_URL;

function required(name: string): string {
  const value = Bun.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set; it goes together with CONTRACT_URL`);
  return value;
}

async function signIn(auth: AuthStub, name: string): Promise<string> {
  const res = await fetch(`${auth.url}/api/v1/auth/session`, { headers: { cookie: `pm_e2e_user=${name}` } });
  return ((await res.json()) as { token: string }).token;
}

/** The server that CONTRACT_SERVER_CMD starts, or the Bun server of this repository. Without the variable both are the same. */
export type ServerChoice = 'under test' | 'bun';

/** The command that starts the server and the folder it runs in. */
function startCommand(server: ServerChoice): { cmd: string[]; cwd: string } {
  const own = Bun.env.CONTRACT_SERVER_CMD?.trim();
  if (own && server === 'under test') return { cmd: own.split(/\s+/), cwd: REPO };
  return { cmd: [BUN, '--no-env-file', 'src/index.ts'], cwd: join(REPO, 'packages/server') };
}

export interface TargetOptions {
  server?: ServerChoice;
  /** Real exchanges and the internet in place of demo mode: for the load run, never for the tests. */
  real?: boolean;
  /** Live mode without the internet: `binanceus` is answered by the server's src/testing/fakeExchange.ts. */
  fakeExchange?: boolean;
  /** More settings for the server. */
  env?: Record<string, string>;
}

export async function openTarget(mode: TargetMode = 'selfhost', { server = 'under test', real = false, fakeExchange = false, env = {} }: TargetOptions = {}): Promise<Target> {
  if (!STARTS_SERVER) {
    return {
      url: required('CONTRACT_URL').replace(/\/$/, ''),
      apiToken: required('CONTRACT_API_TOKEN'),
      alice: required('CONTRACT_USER_TOKEN'),
      bob: required('CONTRACT_OTHER_USER_TOKEN'),
      admin: null,
      pid: null,
      stop: async () => undefined,
    };
  }

  const root = mkdtempSync(join(tmpdir(), 'pm-contract-'));
  const [internalSecret, keyServiceSecret, apiToken, pageToken] = [1, 2, 3, 4].map(() => crypto.randomUUID()) as [string, string, string, string];
  const auth = await startAuthStub({ internalSecret, keyServiceSecret, ownAccountIds: true });
  const proxy = startBlockingProxy();
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  mkdirSync(join(root, 'modules'));
  const log = join(root, 'server.log');
  const { cmd, cwd } = startCommand(server);
  const child = spawnLogged(cmd, {
    cwd,
    label: 'server under test',
    log,
    env: {
      ...baseEnv(),
      PORT: String(port),
      LISTEN_HOST: '127.0.0.1',
      API_TOKEN: apiToken,
      ALLOWED_ORIGINS: url,
      MODULES_DIR: join(root, 'modules'),
      STATIC_DIR: join(root, 'no-client'),
      ...(mode === 'local'
        ? { PROFITMAKER_MODE: 'local', PROFITMAKER_HOME: join(root, 'home'), PROFITMAKER_PAGE_TOKEN: pageToken }
        : {
            DATABASE_URL: `file:${join(root, 'contract.sqlite')}`,
            AUTH_URL: auth.url,
            AUTH_INTERNAL_URL: auth.url,
            AUTH_INTERNAL_SECRET: internalSecret,
            EXCHANGE_KEYS_URL: auth.url,
            EXCHANGE_KEYS_SECRET: keyServiceSecret,
            ALLOW_REGISTRATION: 'true',
          }),
      ...(real
        ? {}
        : {
            ...(fakeExchange ? { BUN_OPTIONS: `--preload ${join(REPO, 'packages/server/src/testing/fakeExchange.ts')}` } : { PROFITMAKER_DEMO: '1' }),
            HTTP_PROXY: proxyUrl,
            HTTPS_PROXY: proxyUrl,
            http_proxy: proxyUrl,
            https_proxy: proxyUrl,
            NO_PROXY: '127.0.0.1,localhost',
            no_proxy: '127.0.0.1,localhost',
          }),
      ...env,
    },
  });
  let exited = false;
  void child.exited.then(() => {
    exited = true;
  });
  const stop = async () => {
    await stopChild(child);
    auth.stop();
    proxy.stop();
    rmSync(root, { recursive: true, force: true });
  };

  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    const healthy = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) }).then(
      (res) => res.ok,
      () => false,
    );
    if (healthy) break;
    if (exited || Date.now() > deadline) {
      const tail = readFileSync(log, 'utf8').slice(-3000);
      await stop();
      throw new Error(`the server under test ${exited ? 'exited' : 'was not healthy in time'}; log tail:\n${tail}`);
    }
    await Bun.sleep(100);
  }
  if (mode === 'local') return { url, apiToken, alice: pageToken, bob: pageToken, admin: pageToken, pid: child.pid, stop };
  const [alice, bob, admin] = await Promise.all([signIn(auth, 'alice'), signIn(auth, 'bob'), signIn(auth, 'admin')]);
  return { url, apiToken, alice, bob, admin, pid: child.pid, stop };
}
