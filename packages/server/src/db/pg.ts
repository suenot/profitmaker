import { inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import { drizzleRepositories, type Db, type DialectHooks } from './drizzleRepos';
import { UniqueViolation, type Repositories, type WorkspaceSeed } from './repositories';

/** Postgres unique_violation. */
export function isPgUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
}

/** Insert a new user's default workspace with an open transaction. */
export async function seedWorkspace(tx: Db, userId: string, seed: WorkspaceSeed): Promise<void> {
  const [group] = await tx.insert(schema.groups).values({ ...seed.group, userId }).returning();
  await tx.insert(schema.dataProviders).values({ ...seed.provider, userId }).onConflictDoNothing();
  const [dashboard] = await tx.insert(schema.dashboards).values({ ...seed.dashboard, userId }).returning();
  if (seed.widgets.length > 0) {
    await tx.insert(schema.widgets).values(seed.widgets.map((w) => ({ ...w, dashboardId: dashboard!.id, groupId: group!.id })));
  }
  const settings = seed.settings({ dashboardId: dashboard!.id, groupId: group!.id });
  if (settings.length > 0) await tx.insert(schema.userSettings).values(settings.map(([key, value]) => ({ userId, key, value })));
}

export function postgresHooks(db: Db): DialectHooks {
  return {
    dialect: 'postgres',
    async ping() {
      try {
        await db.execute(sql`SELECT 1`);
        return true;
      } catch {
        return false;
      }
    },
    async setPositions(positions, ids) {
      // #95: one UPDATE for the batch, each row reading its own position from one JSON document.
      return db
        .update(schema.widgets)
        .set({ position: sql`(${JSON.stringify(positions)}::jsonb -> (${schema.widgets.id}::text))`, updatedAt: new Date() })
        .where(inArray(schema.widgets.id, ids))
        .returning();
    },
    async registerAtomically(user, session, workspace) {
      try {
        return await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(schema.users)
            .values(user)
            .returning({ id: schema.users.id, email: schema.users.email, name: schema.users.name });
          await tx.insert(schema.sessions).values({ userId: created!.id, token: session.token, expiresAt: session.expiresAt });
          await seedWorkspace(tx as unknown as Db, created!.id, workspace(created!.id));
          return created!;
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) throw new UniqueViolation('email already registered');
        throw err;
      }
    },
  };
}

export interface OpenDatabase {
  repos: Repositories;
  close(): Promise<void>;
}

/** Postgres through postgres.js (the client connects on first query). */
export function openPostgres(url: string): OpenDatabase & { db: Db } {
  const client = postgres(url);
  const db = drizzle(client, { schema });
  return { db, repos: drizzleRepositories(db, schema, postgresHooks(db)), close: () => client.end({ timeout: 5 }) };
}
