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

  it('the operator header goes only to operator commands', async () => {
    routes['POST /api/modules/m/enable'] = () => ({ status: 200, body: { module: { id: 'm' } } });
    routes['GET /api/modules/search'] = () => ({ status: 200, body: { results: [{ name: 'profitmaker-module-x', version: '1.0.0', keywords: ['profitmaker-module'], source: 'catalog' }] } });
    const op = req({ 'x-modules-admin-token': 'op-secret' });
    const enabled = await runCommand('modules.enable', { id: 'm' }, op);
    const found = await runCommand('modules.search', { query: 'x y' }, op);
    expect(seen[0]!.headers['x-modules-admin-token']).toBe('op-secret');
    expect(seen[1]!.headers['x-modules-admin-token']).toBeUndefined();
    expect(seen[1]!.path).toBe('/api/modules/search?q=x%20y');
    expect(enabled.value).toEqual({ ok: true, result: { module: { id: 'm' } } });
    expect(found.value).toEqual({ results: [{ name: 'profitmaker-module-x', version: '1.0.0', keywords: ['profitmaker-module'], source: 'catalog' }] });
  });

  it('a module comes by name or by link, and the link reaches the install as it is', async () => {
    routes['POST /api/modules/install'] = () => ({ status: 200, body: { module: { id: 'm' } } });
    const url = 'https://files.example/m-1.0.0.tgz';
    for (const input of [{}, { name: 'm', url }, { url, version: '1.0.0' }]) {
      await expect(runCommand('modules.install', input, req())).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    }
    expect(seen).toEqual([]);
    await runCommand('modules.install', { url }, req());
    expect(seen[0]!.body).toEqual({ url });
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
      send: (user, command) => queueMicrotask(() => resolveUiCommand(user, { id: command.id, ok: true, data: { activeDashboardId: 'd1' } })),
    });
    const out = await runCommand('ui.getState', {}, req());
    expect(out.value).toMatchObject({ ok: true, data: { activeDashboardId: 'd1' } });
  });

  it('every catalog command has a handler', () => {
    expect(Object.keys(handlers).sort()).toEqual([...COMMAND_NAMES].sort());
    expect(Object.keys(COMMANDS)).toHaveLength(COMMAND_NAMES.length);
  });
});