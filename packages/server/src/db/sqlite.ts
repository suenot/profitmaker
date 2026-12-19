import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { drizzle, type BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import * as schema from './schema-sqlite';
import { drizzleRepositories, type Db, type DialectHooks, type Tables } from './drizzleRepos';
import { UniqueViolation, type UserIdentity, type WidgetRow } from './repositories';
import type { OpenDatabase } from './pg';

/**
 * SQLite through bun:sqlite (local mode). One file, WAL journal, foreign keys
 * on. Migrations from drizzle-sqlite/ run at open. bun:sqlite is synchronous,
 * and drizzle cannot hold a transaction across awaits there, so the
 * multi-statement writes use synchronous transactions.
 */

export const SQLITE_MIGRATIONS = join(import.meta.dir, '../../drizzle-sqlite');

type SqliteDb = BunSQLiteDatabase<typeof schema>;

export function isSqliteUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return e?.code === 'SQLITE_CONSTRAINT_UNIQUE' || (typeof e?.message === 'string' && e.message.includes('UNIQUE constraint failed'));
}

function sqliteHooks(db: SqliteDb, raw: Database): DialectHooks {
  return {
    dialect: 'sqlite',
    async ping() {
      try {
        raw.query('SELECT 1').get();
        return true;
      } catch {
        return false;
      }
    },
    async setPositions(positions, ids) {
      return db.transaction((tx) =>
        ids
          .map((id) =>
            tx.update(schema.widgets).set({ position: positions[id], updatedAt: new Date() }).where(eq(schema.widgets.id, id)).returning().get(),
          )
          .filter((row): row is NonNullable<typeof row> => row !== undefined),
      ) as unknown as WidgetRow[];
    },
    async registerAtomically(user, session, workspace) {
      try {
        return db.transaction((tx): UserIdentity => {
          const created = tx
            .insert(schema.users)
            .values(user)
            .returning({ id: schema.users.id, email: schema.users.email, name: schema.users.name })
            .get();
          tx.insert(schema.sessions).values({ userId: created.id, token: session.token, expiresAt: session.expiresAt }).run();
          const seed = workspace(created.id);
          const group = tx.insert(schema.groups).values({ ...seed.group, userId: created.id }).returning().get();
          tx.insert(schema.dataProviders).values({ ...seed.provider, userId: created.id }).onConflictDoNothing().run();
          const dashboard = tx.insert(schema.dashboards).values({ ...seed.dashboard, userId: created.id }).returning().get();
          if (seed.widgets.length > 0) {
            tx.insert(schema.widgets).values(seed.widgets.map((w) => ({ ...w, dashboardId: dashboard.id, groupId: group.id }))).run();
          }
          const settings = seed.settings({ dashboardId: dashboard.id, groupId: group.id });
          if (settings.length > 0) {
            tx.insert(schema.userSettings).values(settings.map(([key, value]) => ({ userId: created.id, key, value }))).run();
          }
          return created;
        });
      } catch (err) {
        if (isSqliteUniqueViolation(err)) throw new UniqueViolation('email already registered');
        throw err;
      }
    },
  };
}

/** Open (and create) the SQLite file at `path` (':memory:' for tests) and bring its schema up to date. */
export function openSqlite(path: string, migrationsFolder: string = SQLITE_MIGRATIONS): OpenDatabase & { raw: Database } {
  // The owner's data: only the owner may read the folder.
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const raw = new Database(path, { create: true });
  raw.run('PRAGMA journal_mode = WAL');
  raw.run('PRAGMA foreign_keys = ON');
  raw.run('PRAGMA busy_timeout = 5000');
  const db = drizzle(raw, { schema });
  migrate(db, { migrationsFolder });
  const repos = drizzleRepositories(db as unknown as Db, schema as unknown as Tables, sqliteHooks(db, raw));
  return {
    raw,
    repos,
    async close() {
      raw.close();
    },
  };
}
