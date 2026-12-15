import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * #95 against a real Postgres: the batched widget UPDATE and the settings
 * upsert. Runs only when TEST_DATABASE_URL points at a disposable database (it
 * applies the migrations there and writes test rows); skipped otherwise, so CI
 * runs the mocked specs only.
 */

const url = process.env.TEST_DATABASE_URL;
const auth = vi.hoisted(() => ({ userId: '' }));

vi.mock('../middleware/requireUser', () => ({
  getUserFromRequest: async () => (auth.userId ? { id: auth.userId, email: 'x@example.com', name: null } : null),
}));

vi.mock('../services/stateEvents', () => ({
  clientIdFromRequest: () => null,
  emitStateChanged: () => {},
}));

describe.skipIf(!url)('batch endpoints on Postgres (#95)', () => {
  let db: any;
  let schema: any;
  let widgetRoutes: any;
  let settingsRoutes: any;
  let eq: any;
  let userA = '';
  let widgetsA: string[] = [];
  let widgetB = '';

  async function call(routes: any, path: string, body: unknown) {
    const response = await routes.handle(
      new Request(`http://localhost${path}`, {
        method: 'PUT',
        headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json().catch(() => null) };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ eq } = await import('drizzle-orm'));
    const { migrate } = await import('drizzle-orm/postgres-js/migrator');
    ({ db, schema } = await import('../db'));
    await migrate(db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname });
    ({ widgetRoutes } = await import('./widgets'));
    ({ settingsRoutes } = await import('./settings'));
    const { createDefaultDashboard } = await import('../services/defaultDashboard');

    const stamp = Date.now();
    const [a] = await db.insert(schema.users).values({ email: `a${stamp}@example.com`, passwordHash: 'x' }).returning();
    const [b] = await db.insert(schema.users).values({ email: `b${stamp}@example.com`, passwordHash: 'x' }).returning();
    const da = await createDefaultDashboard(a.id);
    const db_ = await createDefaultDashboard(b.id);
    userA = a.id;
    widgetsA = (await db.select().from(schema.widgets).where(eq(schema.widgets.dashboardId, da.dashboard.id))).map((w: any) => w.id);
    widgetB = (await db.select().from(schema.widgets).where(eq(schema.widgets.dashboardId, db_.dashboard.id)))[0].id;
    auth.userId = userA;
  });

  it('moves only the caller\'s widgets, each to its own position, stored as JSON objects', async () => {
    const [w1, w2] = widgetsA;
    const before = (await db.select().from(schema.widgets).where(eq(schema.widgets.id, widgetB)))[0];
    const { status, body } = await call(widgetRoutes, '/api/widgets/batch', {
      widgets: [
        { id: w1, position: { x: 1, y: 1, width: 10, height: 10, zIndex: 1 } },
        { id: w2, position: { x: 2, y: 2, width: 20, height: 20, zIndex: 2 } },
        { id: widgetB, position: { x: 99, y: 99, width: 1, height: 1, zIndex: 9 } },
        { id: 'not-a-uuid', position: { x: 0 } },
        { id: w1.toUpperCase(), position: { x: 5, y: 5, width: 50, height: 50, zIndex: 5 } },
      ],
    });
    expect(status).toBe(200);
    expect(body.data.map((r: any) => r.id).sort()).toEqual([w1, w2].sort());

    const rows = await db.select().from(schema.widgets);
    const byId = Object.fromEntries(rows.map((r: any) => [r.id, r]));
    expect(byId[w1].position).toEqual({ x: 5, y: 5, width: 50, height: 50, zIndex: 5 });
    expect(byId[w2].position).toEqual({ x: 2, y: 2, width: 20, height: 20, zIndex: 2 });
    expect(byId[widgetB].position).toEqual(before.position);
  });

  it('upserts settings: updates existing keys and inserts new ones in one call', async () => {
    const { status } = await call(settingsRoutes, '/api/settings', { settings: { theme: 'light', extra: { a: [1, 2] } } });
    expect(status).toBe(200);
    const rows = await db.select().from(schema.userSettings).where(eq(schema.userSettings.userId, userA));
    const byKey = Object.fromEntries(rows.map((r: any) => [r.key, r.value]));
    expect(byKey.theme).toBe('light');
    expect(byKey.extra).toEqual({ a: [1, 2] });
    expect(rows).toHaveLength(5);
  });
});
