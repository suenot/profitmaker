import { Elysia, t } from 'elysia';
import { eq, and, sql } from 'drizzle-orm';
import { db } from '../db';
import { userSettings } from '../db/schema/user_settings';
import { widgetSettings } from '../db/schema/widget_settings';
import { dashboards, widgets } from '../db/schema/dashboards';
import { getUserFromRequest } from '../middleware/requireUser';
import { emitStateChanged, clientIdFromRequest } from '../services/stateEvents';
import { getOptionalUserSettingDefault } from '../services/userSettings';

// #95: keys per bulk write; the client stores a handful of keys per user.
export const MAX_BULK_SETTINGS = 100;

// #93: a widget's settings may only be read or written by the owner of the
// dashboard the widget sits on. A foreign or unknown widget id answers 404, so
// the endpoint does not reveal which widget ids exist.
const ownsWidget = async (widgetId: string, userId: string) => {
  const [row] = await db.select({ id: widgets.id }).from(widgets)
    .innerJoin(dashboards, eq(widgets.dashboardId, dashboards.id))
    .where(and(eq(widgets.id, widgetId), eq(dashboards.userId, userId)));
  return !!row;
};

const widgetParams = t.Object({ widgetId: t.String({ format: 'uuid' }) });

export const settingsRoutes = new Elysia({ prefix: '/api/settings' })

  // Get all user settings
  .get('/', async ({ request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const rows = await db.select().from(userSettings).where(eq(userSettings.userId, user.id));
    const result: Record<string, any> = {};
    for (const row of rows) result[row.key] = row.value;
    return { success: true, data: result };
  })

  // Get specific setting
  .get('/:key', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const [row] = await db.select().from(userSettings)
      .where(and(eq(userSettings.userId, user.id), eq(userSettings.key, params.key)));
    if (!row) {
      const settingDefault = getOptionalUserSettingDefault(params.key);
      if (settingDefault.defined) {
        return { success: true, data: { key: params.key, value: settingDefault.value } };
      }
      set.status = 404;
      return { error: 'Setting not found' };
    }
    return { success: true, data: { key: row.key, value: row.value } };
  })

  // Set a user setting (upsert)
  .put('/:key', async ({ params, body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const existing = await db.select().from(userSettings)
      .where(and(eq(userSettings.userId, user.id), eq(userSettings.key, params.key)));
    const origin = clientIdFromRequest(request);
    if (existing.length > 0) {
      const [row] = await db.update(userSettings)
        .set({ value: body.value, updatedAt: new Date() })
        .where(and(eq(userSettings.userId, user.id), eq(userSettings.key, params.key)))
        .returning();
      emitStateChanged({ userId: user.id, domain: 'settings', action: 'updated', id: row.key, data: { key: row.key, value: row.value }, origin });
      return { success: true, data: { key: row.key, value: row.value } };
    }
    const [row] = await db.insert(userSettings).values({
      userId: user.id,
      key: params.key,
      value: body.value,
    }).returning();
    emitStateChanged({ userId: user.id, domain: 'settings', action: 'created', id: row.key, data: { key: row.key, value: row.value }, origin });
    return { success: true, data: { key: row.key, value: row.value } };
  }, {
    body: t.Object({ value: t.Any() }),
  })

  // Bulk set settings
  .put('/', async ({ body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const entries = Object.entries(body.settings);
    if (entries.length === 0) return { success: true, data: {} };
    // #95: one upsert for the whole batch; the (user_id, key) unique index
    // decides between insert and update.
    await db.insert(userSettings)
      .values(entries.map(([key, value]) => ({ userId: user.id, key, value })))
      .onConflictDoUpdate({
        target: [userSettings.userId, userSettings.key],
        set: { value: sql`excluded.value`, updatedAt: new Date() },
      });
    const results: Record<string, any> = Object.fromEntries(entries);
    const origin = clientIdFromRequest(request);
    for (const [key, value] of Object.entries(results)) {
      emitStateChanged({ userId: user.id, domain: 'settings', action: 'updated', id: key, data: { key, value }, origin });
    }
    return { success: true, data: results };
  }, {
    body: t.Object({ settings: t.Record(t.String(), t.Any(), { maxProperties: MAX_BULK_SETTINGS }) }),
  })

  // Delete a setting
  .delete('/:key', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    await db.delete(userSettings)
      .where(and(eq(userSettings.userId, user.id), eq(userSettings.key, params.key)));
    emitStateChanged({ userId: user.id, domain: 'settings', action: 'deleted', id: params.key, data: { key: params.key }, origin: clientIdFromRequest(request) });
    return { success: true };
  })

  // Widget settings: get
  .get('/widget/:widgetId', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    if (!await ownsWidget(params.widgetId, user.id)) { set.status = 404; return { error: 'Widget not found' }; }
    const [row] = await db.select().from(widgetSettings)
      .where(and(eq(widgetSettings.widgetId, params.widgetId), eq(widgetSettings.userId, user.id)));
    if (!row) { set.status = 404; return { error: 'Widget settings not found' }; }
    return { success: true, data: row.settings };
  }, {
    params: widgetParams,
  })

  // Widget settings: set (upsert)
  .put('/widget/:widgetId', async ({ params, body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    if (!await ownsWidget(params.widgetId, user.id)) { set.status = 404; return { error: 'Widget not found' }; }
    const existing = await db.select().from(widgetSettings)
      .where(and(eq(widgetSettings.widgetId, params.widgetId), eq(widgetSettings.userId, user.id)));
    const origin = clientIdFromRequest(request);
    if (existing.length > 0) {
      const [row] = await db.update(widgetSettings)
        .set({ settings: body.settings, updatedAt: new Date() })
        .where(and(eq(widgetSettings.widgetId, params.widgetId), eq(widgetSettings.userId, user.id)))
        .returning();
      emitStateChanged({ userId: user.id, domain: 'settings', action: 'updated', id: `widget:${params.widgetId}`, data: { widgetId: params.widgetId, settings: row.settings }, origin });
      return { success: true, data: row.settings };
    }
    const [row] = await db.insert(widgetSettings).values({
      widgetId: params.widgetId,
      userId: user.id,
      settings: body.settings,
    }).returning();
    emitStateChanged({ userId: user.id, domain: 'settings', action: 'created', id: `widget:${params.widgetId}`, data: { widgetId: params.widgetId, settings: row.settings }, origin });
    return { success: true, data: row.settings };
  }, {
    params: widgetParams,
    body: t.Object({ settings: t.Any() }),
  });
