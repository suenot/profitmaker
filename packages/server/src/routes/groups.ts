import { Elysia, t } from 'elysia';
import { repos } from '../db';
import { getUserFromRequest } from '../middleware/requireUser';
import { emitStateChanged, clientIdFromRequest } from '../services/stateEvents';

export const groupRoutes = new Elysia({ prefix: '/api/groups' })

  // List all groups for current user
  .get('/', async ({ request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    return { success: true, data: await repos.groups.list(user.id) };
  })

  // Get single group
  .get('/:id', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const group = await repos.groups.get(user.id, params.id);
    if (!group) { set.status = 404; return { error: 'Group not found' }; }
    return { success: true, data: group };
  })

  // Create group
  .post('/', async ({ body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const group = await repos.groups.create({
      userId: user.id,
      name: body.name,
      color: body.color || 'transparent',
      tradingPair: body.tradingPair,
      account: body.account,
      exchange: body.exchange,
      market: body.market,
      description: body.description,
    });
    emitStateChanged({ userId: user.id, domain: 'group', action: 'created', id: group.id, data: group, origin: clientIdFromRequest(request) });
    return { success: true, data: group };
  }, {
    body: t.Object({
      name: t.String(),
      color: t.Optional(t.String()),
      tradingPair: t.Optional(t.Nullable(t.String())),
      account: t.Optional(t.Nullable(t.String())),
      exchange: t.Optional(t.Nullable(t.String())),
      market: t.Optional(t.Nullable(t.String())),
      description: t.Optional(t.Nullable(t.String())),
    }),
  })

  // Update group
  .put('/:id', async ({ params, body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const group = await repos.groups.update(user.id, params.id, body);
    if (!group) { set.status = 404; return { error: 'Group not found' }; }
    emitStateChanged({ userId: user.id, domain: 'group', action: 'updated', id: group.id, data: group, origin: clientIdFromRequest(request) });
    return { success: true, data: group };
  }, {
    body: t.Object({
      name: t.Optional(t.String()),
      color: t.Optional(t.String()),
      tradingPair: t.Optional(t.Nullable(t.String())),
      account: t.Optional(t.Nullable(t.String())),
      exchange: t.Optional(t.Nullable(t.String())),
      market: t.Optional(t.Nullable(t.String())),
      description: t.Optional(t.Nullable(t.String())),
    }),
  })

  // Delete group
  .delete('/:id', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const group = await repos.groups.delete(user.id, params.id);
    if (!group) { set.status = 404; return { error: 'Group not found' }; }
    emitStateChanged({ userId: user.id, domain: 'group', action: 'deleted', id: group.id, data: group, origin: clientIdFromRequest(request) });
    return { success: true };
  });
