import { Elysia, t } from 'elysia';
import { repos } from '../db';
import { getUserFromRequest } from '../middleware/requireUser';
import { emitStateChanged, clientIdFromRequest } from '../services/stateEvents';
import { providerRegistry } from '../providers';

export const providerRoutes = new Elysia({ prefix: '/api/providers' })

  // Server-side providers registered in the ServerProviderRegistry (built-in
  // 'ccxt' + any module-supplied providers). Distinct from the per-user
  // data-provider rows below; this lists what the SERVER can actually serve, so
  // the client/UI/agents can pick a providerId. Read-only, no per-user state.
  .get('/available', () => ({ success: true, data: providerRegistry.list() }))

  // List all providers for current user
  .get('/', async ({ request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    return { success: true, data: await repos.providers.list(user.id) };
  })

  // Create provider
  .post('/', async ({ body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const provider = await repos.providers.create({
      id: body.id || crypto.randomUUID(),
      userId: user.id,
      name: body.name,
      type: body.type,
      status: body.status || 'connected',
      exchanges: body.exchanges || ['*'],
      priority: body.priority ?? 100,
      config: body.config || {},
    });
    emitStateChanged({ userId: user.id, domain: 'provider', action: 'created', id: provider.id, data: provider, origin: clientIdFromRequest(request) });
    return { success: true, data: provider };
  }, {
    body: t.Object({
      id: t.Optional(t.String()),
      name: t.String(),
      type: t.String(),
      status: t.Optional(t.String()),
      exchanges: t.Optional(t.Any()),
      priority: t.Optional(t.Number()),
      config: t.Optional(t.Any()),
    }),
  })

  // Update provider
  .put('/:id', async ({ params, body, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const provider = await repos.providers.update(user.id, params.id, body);
    if (!provider) { set.status = 404; return { error: 'Provider not found' }; }
    emitStateChanged({ userId: user.id, domain: 'provider', action: 'updated', id: provider.id, data: provider, origin: clientIdFromRequest(request) });
    return { success: true, data: provider };
  }, {
    body: t.Object({
      name: t.Optional(t.String()),
      type: t.Optional(t.String()),
      status: t.Optional(t.String()),
      exchanges: t.Optional(t.Any()),
      priority: t.Optional(t.Number()),
      config: t.Optional(t.Any()),
    }),
  })

  // Delete provider
  .delete('/:id', async ({ params, request, set }) => {
    const user = await getUserFromRequest(request);
    if (!user) { set.status = 401; return { error: 'Authentication required' }; }
    const provider = await repos.providers.delete(user.id, params.id);
    if (!provider) { set.status = 404; return { error: 'Provider not found' }; }
    emitStateChanged({ userId: user.id, domain: 'provider', action: 'deleted', id: provider.id, data: provider, origin: clientIdFromRequest(request) });
    return { success: true };
  });
