import { Elysia, t } from 'elysia';
import { repos } from '../db';
import { getUserFromRequest } from '../middleware/requireUser';
import { emitStateChanged, clientIdFromRequest } from '../services/stateEvents';

// Helper: verify dashboard belongs to user
const verifyDashboardOwner = (dashboardId: string, userId: string) => repos.dashboards.owns(userId, dashboardId);

// #95: a batch is one dashboard's drag/resize burst; far more than any layout
// holds, and small enough that one request stays one cheap UPDATE.
export const MAX_BATCH_WIDGETS = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const widgetRoutes = new Elysia({ prefix: '/api/widgets' })

  // List widgets for a dashboard
  .get('/dashboard/:dashboardId', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    if (!await verifyDashboardOwner(params.dashboardId, user.id)) {
      set.status = 403; return { error: 'Not your dashboard' };
    }
    return { success: true, data: await repos.widgets.list(params.dashboardId) };
  })

  // Create widget
  .post('/', async ({ body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    if (!await verifyDashboardOwner(body.dashboardId, user.id)) {
      set.status = 403; return { error: 'Not your dashboard' };
    }
    const widget = await repos.widgets.create({
      dashboardId: body.dashboardId,
      type: body.type,
      defaultTitle: body.defaultTitle || body.type,
      userTitle: body.userTitle,
      position: body.position,
      config: body.config || {},
      groupId: body.groupId,
      showGroupSelector: body.showGroupSelector ?? true,
      isVisible: body.isVisible ?? true,
      isMinimized: false,
    });
    emitStateChanged({ userId: user.id, domain: 'widget', action: 'created', id: widget.id, data: widget, origin: clientIdFromRequest(request) });
    return { success: true, data: widget };
  }, {
    body: t.Object({
      dashboardId: t.String(),
      type: t.String(),
      defaultTitle: t.Optional(t.String()),
      userTitle: t.Optional(t.Nullable(t.String())),
      position: t.Any(),
      config: t.Optional(t.Any()),
      groupId: t.Optional(t.Nullable(t.String())),
      showGroupSelector: t.Optional(t.Boolean()),
      isVisible: t.Optional(t.Boolean()),
    }),
  })

  // Update widget (position, config, title, etc.)
  .put('/:id', async ({ params, body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    // First get the widget to check ownership
    const existing = await repos.widgets.get(params.id);
    if (!existing) { set.status = 404; return { error: 'Widget not found' }; }
    if (!await verifyDashboardOwner(existing.dashboardId, user.id)) {
      set.status = 403; return { error: 'Not your widget' };
    }
    const widget = await repos.widgets.update(params.id, body);
    if (!widget) { set.status = 404; return { error: 'Widget not found' }; }
    emitStateChanged({ userId: user.id, domain: 'widget', action: 'updated', id: widget.id, data: widget, origin: clientIdFromRequest(request) });
    return { success: true, data: widget };
  }, {
    body: t.Object({
      userTitle: t.Optional(t.Nullable(t.String())),
      position: t.Optional(t.Any()),
      preCollapsePosition: t.Optional(t.Any()),
      config: t.Optional(t.Any()),
      groupId: t.Optional(t.Nullable(t.String())),
      showGroupSelector: t.Optional(t.Boolean()),
      isVisible: t.Optional(t.Boolean()),
      isMinimized: t.Optional(t.Boolean()),
    }),
  })

  // Batch update widgets (for drag-and-drop rearrangement)
  .put('/batch', async ({ body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    // Last position per id wins, as the old one-by-one loop did. Ids that are
    // not UUIDs or carry no position cannot match a row or change one.
    const positions = new Map<string, unknown>();
    for (const item of body.widgets) {
      if (UUID_RE.test(item.id) && item.position != null) positions.set(item.id.toLowerCase(), item.position);
    }
    if (positions.size === 0) return { success: true, data: [] };

    // #95: one ownership query and one UPDATE for the whole batch. Unknown and
    // foreign ids are skipped silently, as before.
    const ids = await repos.widgets.ownedIds(user.id, [...positions.keys()]);
    if (ids.length === 0) return { success: true, data: [] };

    const byId = Object.fromEntries(ids.map((id) => [id, positions.get(id.toLowerCase())]));
    const results = await repos.widgets.setPositions(byId);
    const origin = clientIdFromRequest(request);
    for (const updated of results) {
      emitStateChanged({ userId: user.id, domain: 'widget', action: 'updated', id: updated.id, data: updated, origin });
    }
    return { success: true, data: results };
  }, {
    body: t.Object({
      widgets: t.Array(t.Object({ id: t.String(), position: t.Any() }), { maxItems: MAX_BATCH_WIDGETS }),
    }),
  })

  // Delete widget
  .delete('/:id', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const existing = await repos.widgets.get(params.id);
    if (!existing) { set.status = 404; return { error: 'Widget not found' }; }
    if (!await verifyDashboardOwner(existing.dashboardId, user.id)) {
      set.status = 403; return { error: 'Not your widget' };
    }
    await repos.widgets.delete(params.id);
    emitStateChanged({ userId: user.id, domain: 'widget', action: 'deleted', id: existing.id, data: existing, origin: clientIdFromRequest(request) });
    return { success: true };
  });
