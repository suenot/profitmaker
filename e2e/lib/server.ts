/**
 * The Profitmaker server in demo mode, run from source (bun src/index.ts) with
 * an explicit env and the built client as its static dir. startServer() runs
 * it hosted: the run's Postgres, the auth stub and a frozen demo clock.
 * startLocalServer() runs it as a local install does: its own home dir with a
 * SQLite file, a page token, no sign-in. Any request it makes to the internet
 * goes to the blocking proxy. --no-env-file keeps the repo's .env files out.
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freePortPair } from './ports';
import { BUN, baseEnv, spawnLogged, stopChild } from './proc';

/** The demo venue's frozen clock; the browser's clock is frozen at the same instant. */
export const DEMO_NOW = '2026-12-18T12:00:00Z';

interface LaunchOptions {
  repo: string;
  root: string;
  apiToken: string;
  staticDir: string;
  proxyPort: number;
  /** The run's stop signal: the server does not start after it, and a starting one is stopped. */
  signal?: AbortSignal;
}

export interface ServerOptions extends LaunchOptions {
  databaseUrl: string;
  authUrl: string;
  internalSecret: string;
  /** Set: the server takes exchange keys from the separate key service, which the auth stub also stands in for. */
  keyServiceSecret?: string;
}

export interface LocalServerOptions extends LaunchOptions {
  /** PROFITMAKER_HOME: the data and the agent host's file live there. */
  home: string;
  pageToken: string;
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

export const startServer = (opts: ServerOptions): Promise<RunningServer> =>
  launch(opts, {
    DATABASE_URL: opts.databaseUrl,
    PROFITMAKER_DEMO_NOW: DEMO_NOW,
    AUTH_URL: opts.authUrl,
    AUTH_INTERNAL_URL: opts.authUrl,
    AUTH_INTERNAL_SECRET: opts.internalSecret,
    ...(opts.keyServiceSecret ? { EXCHANGE_KEYS_URL: opts.authUrl, EXCHANGE_KEYS_SECRET: opts.keyServiceSecret } : {}),
  });

/** The real clock: dock tokens and order proposals expire by it. */
export const startLocalServer = (opts: LocalServerOptions): Promise<RunningServer> =>
  launch(opts, { PROFITMAKER_MODE: 'local', PROFITMAKER_HOME: opts.home, PROFITMAKER_PAGE_TOKEN: opts.pageToken });

async function launch(opts: LaunchOptions, modeEnv: Record<string, string>): Promise<RunningServer> {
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
      PROFITMAKER_DEMO: '1',
      API_TOKEN: opts.apiToken,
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
      ...modeEnv,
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
