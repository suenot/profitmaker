import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { readRuntimeMode } from '../routes/runtime';
import type { Repositories } from './repositories';

export type * from './repositories';
export { UniqueViolation } from './repositories';

type Env = Record<string, string | undefined>;

export type DatabaseTarget = { kind: 'postgres'; url: string } | { kind: 'sqlite'; path: string };

/** Where the owner's data lives in local mode (PROFITMAKER_HOME, default ~/.profitmaker). */
export function profitmakerHome(env: Env = process.env): string {
  const home = env.PROFITMAKER_HOME?.trim();
  return home ? resolve(home) : join(homedir(), '.profitmaker');
}

/**
 * Which database to open. DATABASE_URL postgres://... is Postgres (cloud and
 * self-host); file:<path> or sqlite:<path> is SQLite; with no URL, local mode
 * uses SQLite in PROFITMAKER_HOME/data. Anything else stops the start.
 */
export function resolveDatabase(env: Env = process.env): DatabaseTarget {
  const url = env.DATABASE_URL?.trim();
  if (url) {
    if (/^postgres(ql)?:\/\//i.test(url)) return { kind: 'postgres', url };
    const file = url.match(/^(?:file|sqlite):(.*)$/i)?.[1];
    if (file !== undefined) {
      const path = file.replace(/^\/\//, '');
      if (!path) throw new Error('DATABASE_URL: file: needs a path, e.g. file:./data/profitmaker.sqlite');
      return { kind: 'sqlite', path: path === ':memory:' || isAbsolute(path) ? path : resolve(path) };
    }
    throw new Error('DATABASE_URL must start with postgres://, postgresql://, file: or sqlite:');
  }
  if (readRuntimeMode(env) === 'local') return { kind: 'sqlite', path: join(profitmakerHome(env), 'data', 'profitmaker.sqlite') };
  throw new Error('DATABASE_URL is not set: use postgres://... (cloud, self-host) or file:<path>; PROFITMAKER_MODE=local defaults to SQLite');
}

async function open(target: DatabaseTarget): Promise<{ repos: Repositories; close(): Promise<void> }> {
  if (target.kind === 'postgres') return (await import('./pg')).openPostgres(target.url);
  return (await import('./sqlite')).openSqlite(target.path);
}

/** The database this server was started with. */
export const databaseTarget = resolveDatabase();
const opened = await open(databaseTarget);

/** Storage for commands, routes and services; they never see the dialect. */
export const repos: Repositories = opened.repos;
export const closeDatabase = opened.close;
