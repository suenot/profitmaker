import { and, asc, count, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type * as pgSchema from './schema';
import {
  type NewUser,
  type Repositories,
  type UserIdentity,
  type WidgetRow,
  type WorkspaceSeed,
} from './repositories';

/**
 * The repositories, written once with drizzle's query builder. Postgres runs
 * them as typed here; SQLite passes its own drizzle instance and tables, which
 * take the same calls (the column names match, see schemaParity.spec.ts).
 * What differs between the dialects comes in through DialectHooks.
 */

export type Db = PostgresJsDatabase<typeof pgSchema>;
export type Tables = typeof pgSchema;

export interface DialectHooks {
  dialect: Repositories['dialect'];
  ping(): Promise<boolean>;
  /** Write positions of widgets already known to exist. */
  setPositions(positions: Record<string, unknown>, ids: string[]): Promise<WidgetRow[]>;
  /** Insert the user, session and workspace in one transaction; returns the user. */
  registerAtomically(
    user: NewUser,
    session: { token: string; expiresAt: Date },
    workspace: (userId: string) => WorkspaceSeed,
  ): Promise<UserIdentity>;
}

const first = <T>(rows: T[]): T | null => rows[0] ?? null;

export function drizzleRepositories(db: Db, t: Tables, hooks: DialectHooks): Repositories {
  const identity = { id: t.users.id, email: t.users.email, name: t.users.name };
  const ownCredential = (userId: string, id: string) => and(eq(t.exchangeCredentials.userId, userId), eq(t.exchangeCredentials.id, id));

  return {
    dialect: hooks.dialect,
    ping: hooks.ping,

    users: {
      async findByEmail(email) {
        return first(
          await db
            .select({ ...identity, passwordHash: t.users.passwordHash, ssoUserId: t.users.ssoUserId })
            .from(t.users)
            .where(eq(t.users.email, email))
            .limit(1),
        );
      },
      async findBySsoUserId(ssoUserId) {
        return first(await db.select(identity).from(t.users).where(eq(t.users.ssoUserId, ssoUserId)).limit(1));
      },
      async bindSso(userId, ssoUserId) {
        return first(
          await db
            .update(t.users)
            .set({ ssoUserId, updatedAt: new Date() })
            .where(and(eq(t.users.id, userId), isNull(t.users.ssoUserId)))
            .returning(identity),
        );
      },
      async createIfAbsent(values) {
        return first(await db.insert(t.users).values(values).onConflictDoNothing().returning(identity));
      },
    },

    sessions: {
      async create(userId, token, expiresAt) {
        await db.insert(t.sessions).values({ userId, token, expiresAt });
      },
      async find(tokens) {
        if (tokens.length === 0) return null;
        return first(
          await db
            .select({ ...identity, expiresAt: t.sessions.expiresAt })
            .from(t.sessions)
            .innerJoin(t.users, eq(t.sessions.userId, t.users.id))
            .where(inArray(t.sessions.token, tokens))
            .limit(1),
        );
      },
      async deleteByTokens(tokens) {
        if (tokens.length > 0) await db.delete(t.sessions).where(inArray(t.sessions.token, tokens));
      },
      async deleteExpired(now) {
        await db.delete(t.sessions).where(lt(t.sessions.expiresAt, now));
      },
    },

    register: hooks.registerAtomically,

    dashboards: {
      list: (userId) => db.select().from(t.dashboards).where(eq(t.dashboards.userId, userId)),
      async get(userId, id) {
        return first(await db.select().from(t.dashboards).where(and(eq(t.dashboards.id, id), eq(t.dashboards.userId, userId))));
      },
      async create(values) {
        const [row] = await db.insert(t.dashboards).values(values).returning();
        return row!;
      },
      async update(userId, id, patch) {
        return first(
          await db
            .update(t.dashboards)
            .set({ ...patch, updatedAt: new Date() })
            .where(and(eq(t.dashboards.id, id), eq(t.dashboards.userId, userId)))
            .returning(),
        );
      },
      async delete(userId, id) {
        return first(await db.delete(t.dashboards).where(and(eq(t.dashboards.id, id), eq(t.dashboards.userId, userId))).returning());
      },
      async owns(userId, id) {
        const rows = await db
          .select({ id: t.dashboards.id })
          .from(t.dashboards)
          .where(and(eq(t.dashboards.id, id), eq(t.dashboards.userId, userId)));
        return rows.length > 0;
      },
    },

    widgets: {
      list: (dashboardId) => db.select().from(t.widgets).where(eq(t.widgets.dashboardId, dashboardId)),
      async get(id) {
        return first(await db.select().from(t.widgets).where(eq(t.widgets.id, id)));
      },
      async create(values) {
        const [row] = await db.insert(t.widgets).values(values).returning();
        return row!;
      },
      async update(id, patch) {
        return first(await db.update(t.widgets).set({ ...patch, updatedAt: new Date() }).where(eq(t.widgets.id, id)).returning());
      },
      async delete(id) {
        await db.delete(t.widgets).where(eq(t.widgets.id, id));
      },
      async owns(userId, widgetId) {
        const rows = await db
          .select({ id: t.widgets.id })
          .from(t.widgets)
          .innerJoin(t.dashboards, eq(t.widgets.dashboardId, t.dashboards.id))
          .where(and(eq(t.widgets.id, widgetId), eq(t.dashboards.userId, userId)));
        return rows.length > 0;
      },
      async ownedIds(userId, ids) {
        if (ids.length === 0) return [];
        const rows = await db
          .select({ id: t.widgets.id })
          .from(t.widgets)
          .innerJoin(t.dashboards, eq(t.widgets.dashboardId, t.dashboards.id))
          .where(and(inArray(t.widgets.id, ids), eq(t.dashboards.userId, userId)));
        return rows.map((r) => r.id);
      },
      async setPositions(positions) {
        const ids = Object.keys(positions);
        return ids.length === 0 ? [] : hooks.setPositions(positions, ids);
      },
    },

    groups: {
      list: (userId) => db.select().from(t.groups).where(eq(t.groups.userId, userId)),
      async get(userId, id) {
        return first(await db.select().from(t.groups).where(and(eq(t.groups.id, id), eq(t.groups.userId, userId))));
      },
      async create(values) {
        const [row] = await db.insert(t.groups).values(values).returning();
        return row!;
      },
      async update(userId, id, patch) {
        return first(
          await db
            .update(t.groups)
            .set({ ...patch, updatedAt: new Date() })
            .where(and(eq(t.groups.id, id), eq(t.groups.userId, userId)))
            .returning(),
        );
      },
      async delete(userId, id) {
        return first(await db.delete(t.groups).where(and(eq(t.groups.id, id), eq(t.groups.userId, userId))).returning());
      },
    },

    providers: {
      list: (userId) => db.select().from(t.dataProviders).where(eq(t.dataProviders.userId, userId)),
      async create(values) {
        const [row] = await db.insert(t.dataProviders).values(values).returning();
        return row!;
      },
      async update(userId, id, patch) {
        return first(
          await db
            .update(t.dataProviders)
            .set({ ...patch, updatedAt: new Date() })
            .where(and(eq(t.dataProviders.id, id), eq(t.dataProviders.userId, userId)))
            .returning(),
        );
      },
      async delete(userId, id) {
        return first(
          await db.delete(t.dataProviders).where(and(eq(t.dataProviders.id, id), eq(t.dataProviders.userId, userId))).returning(),
        );
      },
    },

    conditional: {
      async create(values) {
        const [row] = await db.insert(t.conditionalOrders).values(values).returning();
        return row!;
      },
      listActive: () => db.select().from(t.conditionalOrders).where(eq(t.conditionalOrders.status, 'active')),
      list: (userId, all) =>
        db
          .select()
          .from(t.conditionalOrders)
          .where(all ? eq(t.conditionalOrders.userId, userId) : and(eq(t.conditionalOrders.userId, userId), eq(t.conditionalOrders.status, 'active')))
          .orderBy(desc(t.conditionalOrders.createdAt))
          .limit(500),
      async countActive(userId) {
        const [r] = await db
          .select({ n: count() })
          .from(t.conditionalOrders)
          .where(and(eq(t.conditionalOrders.userId, userId), eq(t.conditionalOrders.status, 'active')));
        return Number(r?.n ?? 0);
      },
      async claim(id) {
        // One statement: of two processes (or two price ticks) only one moves it.
        return first(
          await db
            .update(t.conditionalOrders)
            .set({ status: 'triggered', firedAt: new Date(), updatedAt: new Date() })
            .where(and(eq(t.conditionalOrders.id, id), eq(t.conditionalOrders.status, 'active')))
            .returning(),
        );
      },
      async update(id, patch) {
        return first(await db.update(t.conditionalOrders).set({ ...patch, updatedAt: new Date() }).where(eq(t.conditionalOrders.id, id)).returning());
      },
      async cancel(userId, id) {
        return first(
          await db
            .update(t.conditionalOrders)
            .set({ status: 'canceled', updatedAt: new Date() })
            .where(and(eq(t.conditionalOrders.id, id), eq(t.conditionalOrders.userId, userId), eq(t.conditionalOrders.status, 'active')))
            .returning(),
        );
      },
      cancelGroup: (userId, group, exceptId) =>
        db
          .update(t.conditionalOrders)
          .set({ status: 'canceled', message: 'another order of its group fired', updatedAt: new Date() })
          .where(
            and(
              eq(t.conditionalOrders.userId, userId),
              eq(t.conditionalOrders.ocoGroup, group),
              ne(t.conditionalOrders.id, exceptId),
              eq(t.conditionalOrders.status, 'active'),
            ),
          )
          .returning(),
    },

    settings: {
      list: (userId) => db.select().from(t.userSettings).where(eq(t.userSettings.userId, userId)),
      async get(userId, key) {
        return first(await db.select().from(t.userSettings).where(and(eq(t.userSettings.userId, userId), eq(t.userSettings.key, key))));
      },
      async put(userId, key, value) {
        const where = and(eq(t.userSettings.userId, userId), eq(t.userSettings.key, key));
        const updated = first(await db.update(t.userSettings).set({ value, updatedAt: new Date() }).where(where).returning());
        if (updated) return { row: updated, created: false };
        const [row] = await db.insert(t.userSettings).values({ userId, key, value }).returning();
        return { row: row!, created: true };
      },
      async putMany(userId, entries) {
        if (entries.length === 0) return;
        // #95: one statement for the batch; the (user_id, key) unique index
        // decides insert or update. Postgres and SQLite both read excluded.*.
        await db
          .insert(t.userSettings)
          .values(entries.map(([key, value]) => ({ userId, key, value })))
          .onConflictDoUpdate({
            target: [t.userSettings.userId, t.userSettings.key],
            set: { value: sql`excluded.value`, updatedAt: new Date() },
          });
      },
      async delete(userId, key) {
        await db.delete(t.userSettings).where(and(eq(t.userSettings.userId, userId), eq(t.userSettings.key, key)));
      },
      async getWidget(widgetId, userId) {
        return first(
          await db.select().from(t.widgetSettings).where(and(eq(t.widgetSettings.widgetId, widgetId), eq(t.widgetSettings.userId, userId))),
        );
      },
      async putWidget(widgetId, userId, settings) {
        const where = and(eq(t.widgetSettings.widgetId, widgetId), eq(t.widgetSettings.userId, userId));
        const updated = first(await db.update(t.widgetSettings).set({ settings, updatedAt: new Date() }).where(where).returning());
        if (updated) return { row: updated, created: false };
        const [row] = await db.insert(t.widgetSettings).values({ widgetId, userId, settings }).returning();
        return { row: row!, created: true };
      },
    },

    secrets: {
      async get(userId, name) {
        const where = and(eq(t.userSecrets.userId, userId), eq(t.userSecrets.name, name));
        return first(await db.select({ sealed: t.userSecrets.sealed }).from(t.userSecrets).where(where))?.sealed ?? null;
      },
      async put(userId, name, sealed) {
        await db
          .insert(t.userSecrets)
          .values({ userId, name, sealed })
          .onConflictDoUpdate({ target: [t.userSecrets.userId, t.userSecrets.name], set: { sealed, updatedAt: new Date() } });
      },
      async delete(userId, name) {
        await db.delete(t.userSecrets).where(and(eq(t.userSecrets.userId, userId), eq(t.userSecrets.name, name)));
      },
    },

    credentials: {
      list: (userId) =>
        db.select().from(t.exchangeCredentials).where(eq(t.exchangeCredentials.userId, userId)).orderBy(asc(t.exchangeCredentials.createdAtUs), asc(t.exchangeCredentials.id)),
      get: async (userId, id) => first(await db.select().from(t.exchangeCredentials).where(ownCredential(userId, id))),
      insert: async (row) => first(await db.insert(t.exchangeCredentials).values(row).returning())!,
      update: async (userId, id, was, patch) =>
        first(
          await db
            .update(t.exchangeCredentials)
            .set(patch)
            .where(and(ownCredential(userId, id), eq(t.exchangeCredentials.sealed, was)))
            .returning(),
        ),
      delete: async (userId, id) => (await db.delete(t.exchangeCredentials).where(ownCredential(userId, id)).returning({ id: t.exchangeCredentials.id })).length > 0,
      sealedWithOther: (keyId) => db.select().from(t.exchangeCredentials).where(ne(t.exchangeCredentials.keyId, keyId)),
    },
  };
}
