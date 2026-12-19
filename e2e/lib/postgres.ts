/**
 * A throwaway Postgres cluster for one run: initdb into the run's temp dir,
 * listen on a free loopback port only (no unix socket), no durability.
 */

import { appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { freePort } from './ports';
import { run, type RunOptions } from './proc';

const KNOWN_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/opt/postgresql@16/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
];

/** Where initdb and pg_ctl live: E2E_PG_BIN, then PATH, then the usual install dirs. */
export function findPgBin(): string {
  const fromEnv = Bun.env.E2E_PG_BIN;
  if (fromEnv) return fromEnv;
  const onPath = Bun.which('initdb');
  if (onPath) return dirname(onPath);
  const known = KNOWN_DIRS.find((dir) => existsSync(join(dir, 'initdb')));
  if (known) return known;
  throw new Error('initdb not found: install PostgreSQL 16+ (brew install postgresql@17) or set E2E_PG_BIN');
}

export interface PostgresOptions {
  env: Record<string, string>;
  /** The run's stop signal: initdb and createdb stop on it, and no step starts after it. */
  signal?: AbortSignal;
  /**
   * Receives stop() before the server starts, so the caller's teardown also
   * covers a server that came up although its start failed. stop() throws
   * while PostgreSQL still runs on the data dir, which then has to stay.
   */
  onStop(stop: () => Promise<void>): void;
}

export async function startPostgres(root: string, opts: PostgresOptions): Promise<{ url: string }> {
  const bin = findPgBin();
  const data = join(root, 'pgdata');
  const { env, signal } = opts;
  const step = (label: string): RunOptions => ({ env, label, signal });
  await run([join(bin, 'initdb'), '-D', data, '-U', 'pm', '--auth=trust', '-E', 'UTF8', '--locale=C', '--no-sync'], step('initdb'));
  const port = freePort();
  appendFileSync(
    join(data, 'postgresql.conf'),
    [
      '',
      '# e2e: loopback TCP only, no unix socket, no durability',
      "listen_addresses = '127.0.0.1'",
      `port = ${port}`,
      "unix_socket_directories = ''",
      'fsync = off',
      'synchronous_commit = off',
      'full_page_writes = off',
      '',
    ].join('\n'),
  );
  const pgCtl = join(bin, 'pg_ctl');
  /** pg_ctl status exits 0 while a server runs on this data dir. */
  const running = async () => {
    const child = Bun.spawn([pgCtl, '-D', data, 'status'], { env, stdout: 'ignore', stderr: 'ignore' });
    return (await child.exited) === 0;
  };
  // pg_ctl -w gives up after its timeout but leaves the server starting or
  // stopping in the background. So stop() checks the outcome: a fast shutdown,
  // then an immediate one, then an error that says how to stop it by hand.
  // The teardown runs it after a signal, so its commands ignore the signal.
  const stop = async () => {
    await run([pgCtl, '-D', data, '-m', 'fast', '-w', 'stop'], { env, label: 'pg_ctl stop' }).catch(() => {});
    if (!(await running())) return;
    await run([pgCtl, '-D', data, '-m', 'immediate', '-w', 'stop'], { env, label: 'pg_ctl stop -m immediate' }).catch(() => {});
    if (await running()) throw new Error(`PostgreSQL still runs on ${data}; stop it with: ${pgCtl} -D ${data} -m immediate stop`);
  };
  opts.onStop(stop);
  // The signal does not cut pg_ctl start short: the server it forks would
  // outlive it. The start runs to its end, and the teardown stops the server.
  signal?.throwIfAborted();
  await run([pgCtl, '-D', data, '-l', join(root, 'postgres.log'), '-w', '-t', '60', 'start'], { env, label: 'pg_ctl start' });
  await run([join(bin, 'createdb'), '-h', '127.0.0.1', '-p', String(port), '-U', 'pm', 'profitmaker'], step('createdb'));
  return { url: `postgres://pm@127.0.0.1:${port}/profitmaker` };
}
