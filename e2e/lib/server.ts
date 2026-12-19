/**
 * The Profitmaker server in demo mode, run from source (bun src/index.ts) with
 * an explicit env: the run's Postgres, the auth stub, the built client as its
 * static dir and a frozen demo clock. Any request it makes to the internet
 * goes to the blocking proxy. --no-env-file keeps the repo's .env files out.
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freePortPair } from './ports';
import { BUN, baseEnv, spawnLogged, stopChild } from './proc';

/** The demo venue's frozen clock; the browser's clock is frozen at the same instant. */
export const DEMO_NOW = '2026-12-18T12:00:00Z';

export interface ServerOptions {
  repo: string;
  root: string;
  databaseUrl: string;
  authUrl: string;
  internalSecret: string;
  apiToken: string;
  staticDir: string;
  proxyPort: number;
  /** The run's stop signal: the server does not start after it, and a starting one is stopped. */
  signal?: AbortSignal;
}

export interface RunningServer {
  url: string;
  log: string;
  stop(): Promise<void>;
}

const tail = (path: string) => {
  try {
    return readFileSync(path, 'utf8').slice(-3000);
  } catch {
    return '(no log)';
  }
};

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const port = freePortPair();
  const url = `http://127.0.0.1:${port}`;
  const modulesDir = join(opts.root, 'modules');
  mkdirSync(modulesDir, { recursive: true });
  const log = join(opts.root, 'server.log');
  const proxy = `http://127.0.0.1:${opts.proxyPort}`;
  const child = spawnLogged([BUN, '--no-env-file', 'src/index.ts'], {
    cwd: join(opts.repo, 'packages/server'),
    env: {
      ...baseEnv(),
      PORT: String(port),
      // Both ports on loopback only: the auth stub signs in anyone who asks.
      LISTEN_HOST: '127.0.0.1',
      DATABASE_URL: opts.databaseUrl,
      PROFITMAKER_DEMO: '1',
      PROFITMAKER_DEMO_NOW: DEMO_NOW,
      API_TOKEN: opts.apiToken,
      AUTH_URL: opts.authUrl,
      AUTH_INTERNAL_URL: opts.authUrl,
      AUTH_INTERNAL_SECRET: opts.internalSecret,
      STATIC_DIR: opts.staticDir,
      MODULES_DIR: modulesDir,
      // The page and Socket.IO (PORT+1) are different origins.
      ALLOWED_ORIGINS: url,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
    },
    label: 'server',
    log,
    signal: opts.signal,
  });
  const stop = () => stopChild(child);
  let exited = false;
  void child.exited.then(() => {
    exited = true;
  });
  const deadline = Date.now() + 60_000;
  try {
    for (;;) {
      opts.signal?.throwIfAborted();
      if (exited) throw new Error(`the server exited before it was healthy; log tail:\n${tail(log)}`);
      const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) })
        .then((res) => (res.ok ? (res.json() as Promise<{ demo?: unknown }>) : null))
        .catch(() => null);
      if (health) {
        if (health.demo !== true) throw new Error('the server answers /health but is not in demo mode');
        return { url, log, stop };
      }
      if (Date.now() > deadline) throw new Error(`the server was not healthy after 60 s; log tail:\n${tail(log)}`);
      await Bun.sleep(250);
    }
  } catch (error) {
    // Not healthy, or the run is stopping: the child must not outlive this call.
    await stop();
    throw error;
  }
}
