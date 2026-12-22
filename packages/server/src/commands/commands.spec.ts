import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';
import { COMMAND_NAMES, COMMANDS, tickerSchema } from '@profitmaker/types/contract';

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async (r: Request) => (r.headers.get('authorization') === 'Bearer good' ? { id: 'u1', email: 'u@x', name: null } : null),
  getSsoContextFromRequest: async () => null,
}));

const { runCommand } = await import('./routes');
const { handlers } = await import('./handlers');
const { setInternalHandler } = await import('./internal');
const { setUiCommandsV2, resolveUiCommand } = await import('../services/uiCommands');
const { providerRegistry } = await import('../providers/registry');
const { createDemoProviderFactory } = await import('../providers/demoProvider');

type Seen = { method: string; path: string; body: unknown; headers: Record<string, string> };
let seen: Seen[] = [];
let routes: Record<string, (body: unknown) => { status: number; body: unknown }> = {};

const ISO = '2026-12-19T10:00:00.123Z';
const dashRow = { id: 'd1', userId: 'u1', title: 'Main', description: null, layout: {}, isDefault: true, createdAt: ISO, updatedAt: ISO };
const widgetRow = {
  id: 'w1', dashboardId: 'd1', type: 'chart', defaultTitle: 'Chart', userTitle: null,
  position: { x: 10, y: 20, width: 300, height: 200, zIndex: 3 }, preCollapsePosition: null, config: {},
  groupId: null, showGroupSelector: true, isVisible: true, isMinimized: false, createdAt: ISO, updatedAt: ISO,
};

beforeAll(() => {
  setInternalHandler(async (req) => {
    const url = new URL(req.url);
    const body = req.method === 'GET' || req.method === 'DELETE' ? undefined : await req.json();
    seen.push({ method: req.method, path: url.pathname + url.search, body, headers: Object.fromEntries(req.headers) });
    const route = routes[`${req.method} ${url.pathname}`];
    const answer = route ? route(body) : { status: 404, body: { error: 'Not found' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
  providerRegistry.register(createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * US_PER_MS) }));
});

afterEach(() => {
  seen = [];
  routes = {};
});

const req = (headers: Record<string, string> = {}) => new Request('http://x/api/v2/commands/x', { headers: { authorization: 'Bearer good', ...headers } });

describe('runCommand', () => {
  it('refuses an unknown command, a stranger and bad input', async () => {
    await expect(runCommand('widgets.explode', {}, req())).rejects.toMatchObject({ body: { code: 'NOT_FOUND' } });
    await expect(runCommand('dashboards.list', {}, new Request('http://x'))).rejects.toMatchObject({ body: { code: 'UNAUTHORIZED' } });
    await expect(runCommand('widgets.move', { widget_id: 'w1', x: 'left' }, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(runCommand('dashboards.delete', { dashboard_id: 'd1', confirm: false }, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    expect(seen).toEqual([]);
  });

  it('dashboards.create: snake_case in, camelCase to the v1 route, contract out', async () => {
    routes['POST /api/dashboards'] = (body) => ({ status: 200, body: { success: true, data: { ...dashRow, ...(body as object) } } });
    const out = await runCommand('dashboards.create', { title: 'Main', is_default: true }, req({ 'x-client-id': 'page-1' }));
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/dashboards', body: { title: 'Main', isDefault: true } });
    expect(seen[0]!.headers['x-client-id']).toBe('page-1');
    expect(seen[0]!.headers.authorization).toBe('Bearer good');
    expect(out.value).toEqual({
      id: 'd1', title: 'Main', description: null, is_default: true, layout: {},
      created_ts_us: Date.parse(ISO) * 1000, updated_ts_us: Date.parse(ISO) * 1000,
    });
  });

  it('widgets.move keeps the size and the z-order', async () => {
    routes['GET /api/dashboards'] = () => ({ status: 200, body: { data: [dashRow] } });
    routes['GET /api/dashboards/d1'] = () => ({ status: 200, body: { data: { ...dashRow, widgets: [widgetRow] } } });
    routes['PUT /api/widgets/w1'] = (body) => ({ status: 200, body: { data: { ...widgetRow, ...(body as object) } } });
    const out = await runCommand('widgets.move', { widget_id: 'w1', x: 50, y: 60 }, req());
    expect(seen.at(-1)).toMatchObject({ method: 'PUT', body: { position: { x: 50, y: 60, width: 300, height: 200, zIndex: 3 } } });
    expect((out.value as { position: unknown }).position).toEqual({ x: 50, y: 60, width: 300, height: 200, z_index: 3 });
  });

  it('a v1 refusal keeps its status and message', async () => {
    routes['PUT /api/widgets/w9'] = () => ({ status: 403, body: { error: 'Not your widget' } });
    await expect(runCommand('widgets.update', { widget_id: 'w9', is_visible: false }, req())).rejects.toMatchObject({
      body: { code: 'FORBIDDEN', message: 'Not your widget' },
    });
    expect(seen[0]!.body).toEqual({ isVisible: false });
  });

  it('widgets.update can clear the title and the group with null', async () => {
    routes['PUT /api/widgets/w1'] = (body) => ({ status: 200, body: { data: { ...widgetRow, ...(body as object) } } });
    await runCommand('widgets.update', { widget_id: 'w1', user_title: null, group_id: null }, req());
    expect(seen[0]!.body).toEqual({ userTitle: null, groupId: null });
  });

  it('widgets.update sends a frame and clears the restore frame with null', async () => {
    routes['PUT /api/widgets/w1'] = (body) => ({ status: 200, body: { data: { ...widgetRow, ...(body as object) } } });
    const out = await runCommand(
      'widgets.update',
      { widget_id: 'w1', is_minimized: false, position: { x: 1, y: 2, width: 300, height: 200, z_index: 7 }, pre_collapse_position: null },
      req(),
    );
    expect(seen[0]!.body).toEqual({ isMinimized: false, position: { x: 1, y: 2, width: 300, height: 200, zIndex: 7 }, preCollapsePosition: null });
    expect((out.value as { pre_collapse_position: unknown }).pre_collapse_position).toBeNull();
  });

  it('widgets.duplicate copies a collapsed widget with the frame it had before, not its strip slot', async () => {
    const collapsed = { ...widgetRow, isMinimized: true, userTitle: 'Mine', position: { x: 0, y: 860, width: 200, height: 40, zIndex: 3 }, preCollapsePosition: { x: 10, y: 20, width: 300, height: 200, zIndex: 3 } };
    routes['GET /api/dashboards'] = () => ({ status: 200, body: { data: [dashRow] } });
    routes['GET /api/dashboards/d1'] = () => ({ status: 200, body: { data: { ...dashRow, widgets: [collapsed] } } });
    routes['POST /api/widgets'] = (body) => ({ status: 201, body: { data: { ...widgetRow, id: 'w2', ...(body as object) } } });
    await runCommand('widgets.duplicate', { widget_id: 'w1' }, req());
    expect(seen.at(-1)!.body).toMatchObject({ dashboardId: 'd1', type: 'chart', userTitle: 'Mine', position: { x: 34, y: 44, width: 300, height: 200 }, isVisible: true });
  });

  it('widgets.setFrames writes every frame in one batch', async () => {
    routes['PUT /api/widgets/batch'] = (body) => ({
      status: 200,
      body: {
        data: (body as { widgets: Array<{ id: string; position: object }> }).widgets.map((w) => ({ ...widgetRow, id: w.id, position: w.position })),
      },
    });
    const out = await runCommand(
      'widgets.setFrames',
      {
        frames: [
          { widget_id: 'w1', position: { x: 0, y: 0, width: 250, height: 150, z_index: 2 } },
          { widget_id: 'w2', position: { x: 300, y: 0, width: 250, height: 150 } },
        ],
      },
      req(),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      method: 'PUT',
      path: '/api/widgets/batch',
      body: {
        widgets: [
          { id: 'w1', position: { x: 0, y: 0, width: 250, height: 150, zIndex: 2 } },
          { id: 'w2', position: { x: 300, y: 0, width: 250, height: 150 } },
        ],
      },
    });
    expect((out.value as { widgets: Array<{ id: string }> }).widgets.map((w) => w.id)).toEqual(['w1', 'w2']);
    await expect(runCommand('widgets.setFrames', { frames: [] }, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
  });

  it('groups.update renames and clears fields with null', async () => {
    const groupRow = { id: 'g1', name: 'Old', color: 'transparent', tradingPair: 'BTC/USDT', account: null, exchange: 'binance', market: 'spot', description: 'x', createdAt: ISO, updatedAt: ISO };
    routes['PUT /api/groups/g1'] = (body) => ({ status: 200, body: { data: { ...groupRow, ...(body as object) } } });
    const out = await runCommand('groups.update', { group_id: 'g1', name: 'Scalp', color: '#F44336', description: null }, req());
    expect(seen[0]!.body).toEqual({ name: 'Scalp', color: '#F44336', description: null });
    expect(out.value).toMatchObject({ id: 'g1', name: 'Scalp', color: '#F44336', description: null, trading_pair: 'BTC/USDT' });
    await expect(runCommand('groups.update', { group_id: 'g1', color: 'plaid' }, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
  });

  it('settings commands read, write and delete one key', async () => {
    const store: Record<string, unknown> = { theme: 'dark' };
    routes['GET /api/settings'] = () => ({ status: 200, body: { success: true, data: store } });
    routes['GET /api/settings/theme'] = () => ({ status: 200, body: { success: true, data: { key: 'theme', value: store.theme } } });
    routes['GET /api/settings/missing'] = () => ({ status: 404, body: { error: 'Setting not found' } });
    routes['PUT /api/settings/builtinWidgets.disabled'] = (body) => {
      store['builtinWidgets.disabled'] = (body as { value: unknown }).value;
      return { status: 200, body: { success: true, data: { key: 'builtinWidgets.disabled', value: store['builtinWidgets.disabled'] } } };
    };
    routes['DELETE /api/settings/theme'] = () => ({ status: 200, body: { success: true } });

    expect((await runCommand('settings.get', { key: 'theme' }, req())).value).toEqual({ key: 'theme', value: 'dark' });
    expect((await runCommand('settings.get', { key: 'missing' }, req())).value).toEqual({ key: 'missing', value: null });
    const set = await runCommand('settings.set', { key: 'builtinWidgets.disabled', value: ['heatmap'] }, req());
    expect(set.value).toEqual({ key: 'builtinWidgets.disabled', value: ['heatmap'] });
    expect((await runCommand('settings.list', {}, req())).value).toEqual({ settings: { theme: 'dark', 'builtinWidgets.disabled': ['heatmap'] } });
    expect((await runCommand('settings.delete', { key: 'theme' }, req())).value).toEqual({ deleted: 'theme' });
    await expect(runCommand('settings.set', { key: 'theme' }, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(runCommand('settings.set', { key: 'theme', value: null }, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    for (const key of ['.', '..', '__proto__', 'a/b', '']) {
      await expect(runCommand('settings.get', { key }, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    }
  });

  it('the operator header goes only to operator commands', async () => {
    routes['POST /api/modules/m/enable'] = () => ({ status: 200, body: { module: { id: 'm' } } });
    routes['GET /api/modules/search'] = () => ({ status: 200, body: { results: [{ name: 'profitmaker-module-x', version: '1.0.0', keywords: ['profitmaker-module'] }] } });
    const op = req({ 'x-modules-admin-token': 'op-secret' });
    const enabled = await runCommand('modules.enable', { id: 'm' }, op);
    const found = await runCommand('modules.search', { query: 'x y' }, op);
    expect(seen[0]!.headers['x-modules-admin-token']).toBe('op-secret');
    expect(seen[1]!.headers['x-modules-admin-token']).toBeUndefined();
    expect(seen[1]!.path).toBe('/api/modules/search?q=x%20y');
    expect(enabled.value).toEqual({ ok: true, result: { module: { id: 'm' } } });
    expect(found.value).toEqual({ results: [{ name: 'profitmaker-module-x', version: '1.0.0', keywords: ['profitmaker-module'] }] });
  });

  it('market commands answer contract v1 from the registry', async () => {
    const out = await runCommand('market.ticker', { exchange: 'binance', symbol: 'BTC/USDT' }, req());
    expect(out.provider).toBe('demo');
    expect(tickerSchema.safeParse(out.value).success).toBe(true);
  });

  it('ui commands reach a connected page, and say so when none is', async () => {
    setUiCommandsV2({ count: () => 0, send: () => undefined });
    await expect(runCommand('ui.getState', {}, req())).rejects.toMatchObject({ body: { code: 'NO_UI_CLIENT' } });
    setUiCommandsV2({
      count: () => 1,
      send: (_user, command) => queueMicrotask(() => resolveUiCommand({ id: command.id, ok: true, data: { activeDashboardId: 'd1' } })),
    });
    const out = await runCommand('ui.getState', {}, req());
    expect(out.value).toMatchObject({ ok: true, data: { activeDashboardId: 'd1' } });
  });

  it('every catalog command has a handler', () => {
    expect(Object.keys(handlers).sort()).toEqual([...COMMAND_NAMES].sort());
    expect(Object.keys(COMMANDS)).toHaveLength(COMMAND_NAMES.length);
  });
});
