import { Elysia, t } from 'elysia';
import { repos } from '../db';
import { getUserFromRequest } from '../middleware/requireUser';
import { emitStateChanged, clientIdFromRequest } from '../services/stateEvents';
import { getOptionalUserSettingDefault } from '../services/userSettings';

// #95: keys per bulk write; the client stores a handful of keys per user.
export const MAX_BULK_SETTINGS = 100;

// #93: a widget's settings may only be read or written by the owner of the
// dashboard the widget sits on. A foreign or unknown widget id answers 404, so
// the endpoint does not reveal which widget ids exist.
const ownsWidget = (widgetId: string, userId: string) => repos.widgets.owns(userId, widgetId);

const widgetParams = t.Object({ widgetId: t.String({ format: 'uuid' }) });

export const settingsRoutes = new Elysia({ prefix: '/api/settings' })

  // Get all user settings
  .get('/', async ({ request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const rows = await repos.settings.list(user.id);
    // fromEntries makes every key an own property, whatever its name.
    const result: Record<string, any> = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    return { success: true, data: result };
  })

  // Get specific setting
  .get('/:key', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const row = await repos.settings.get(user.id, params.key);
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
    const origin = clientIdFromRequest(request);
    const { row, created } = await repos.settings.put(user.id, params.key, body.value);
    emitStateChanged({ userId: user.id, domain: 'settings', action: created ? 'created' : 'updated', id: row.key, data: { key: row.key, value: row.value }, origin });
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
    await repos.settings.putMany(user.id, entries);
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
    await repos.settings.delete(user.id, params.key);
    emitStateChanged({ userId: user.id, domain: 'settings', action: 'deleted', id: params.key, data: { key: params.key }, origin: clientIdFromRequest(request) });
    return { success: true };
  })

  // Widget settings: get
  .get('/widget/:widgetId', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    if (!await ownsWidget(params.widgetId, user.id)) { set.status = 404; return { error: 'Widget not found' }; }
    const row = await repos.settings.getWidget(params.widgetId, user.id);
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
    const origin = clientIdFromRequest(request);
    const { row, created } = await repos.settings.putWidget(params.widgetId, user.id, body.settings);
    emitStateChanged({ userId: user.id, domain: 'settings', action: created ? 'created' : 'updated', id: `widget:${params.widgetId}`, data: { widgetId: params.widgetId, settings: row.settings }, origin });
    return { success: true, data: row.settings };
  }, {
    params: widgetParams,
    body: t.Object({ settings: t.Any() }),
  });
