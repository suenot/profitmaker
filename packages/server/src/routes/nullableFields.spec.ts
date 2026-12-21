import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #205: the client clears a widget title, a widget group or a group instrument
 * by sending `null` (JSON drops `undefined`). The nullable columns must accept
 * it; the required ones must still refuse it. The repositories are mocked.
 */

const mocks = vi.hoisted(() => ({
  widgetGet: vi.fn(),
  owns: vi.fn(),
  widgetUpdate: vi.fn(),
  widgetCreate: vi.fn(),
  groupUpdate: vi.fn(),
  groupCreate: vi.fn(),
  emit: vi.fn(),
}));

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getUserFromRequest: async () => ({ id: 'user-1', email: 'u@example.com', name: null }),
}));

vi.mock('../db', () => ({
  repos: {
    dashboards: { owns: (...args: unknown[]) => mocks.owns(...args) },
    widgets: {
      get: (...args: unknown[]) => mocks.widgetGet(...args),
      update: (...args: unknown[]) => mocks.widgetUpdate(...args),
      create: (...args: unknown[]) => mocks.widgetCreate(...args),
    },
    groups: {
      update: (...args: unknown[]) => mocks.groupUpdate(...args),
      create: (...args: unknown[]) => mocks.groupCreate(...args),
    },
  },
}));

vi.mock('../services/stateEvents', () => ({
  clientIdFromRequest: () => null,
  emitStateChanged: (...args: unknown[]) => mocks.emit(...args),
}));

const { widgetRoutes } = await import('./widgets');
const { groupRoutes } = await import('./groups');

const WIDGET = '11111111-1111-4111-8111-111111111111';
const GROUP = '22222222-2222-4222-8222-222222222222';
const DASHBOARD = '33333333-3333-4333-8333-333333333333';

type App = { handle: (request: Request) => Promise<Response> };

async function send(app: App, method: 'POST' | 'PUT', path: string, body: unknown): Promise<number> {
  const response = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return response.status;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.widgetGet.mockResolvedValue({ id: WIDGET, dashboardId: DASHBOARD });
  mocks.owns.mockResolvedValue(true);
  mocks.widgetUpdate.mockResolvedValue({ id: 'row-1' });
  mocks.widgetCreate.mockResolvedValue({ id: 'row-1' });
  mocks.groupUpdate.mockResolvedValue({ id: 'row-1' });
  mocks.groupCreate.mockResolvedValue({ id: 'row-1' });
});

describe('clearing nullable fields with null (#205)', () => {
  it('resets a widget title and group', async () => {
    expect(await send(widgetRoutes, 'PUT', `/api/widgets/${WIDGET}`, { userTitle: null, groupId: null })).toBe(200);
    expect(mocks.widgetUpdate).toHaveBeenCalledWith(WIDGET, expect.objectContaining({ userTitle: null, groupId: null }));
  });

  it('clears a group instrument', async () => {
    const cleared = { tradingPair: null, account: null, exchange: null, market: null, description: null };
    expect(await send(groupRoutes, 'PUT', `/api/groups/${GROUP}`, cleared)).toBe(200);
    expect(mocks.groupUpdate).toHaveBeenCalledWith('user-1', GROUP, expect.objectContaining(cleared));
  });

  it('accepts null on create too', async () => {
    const widget = { dashboardId: DASHBOARD, type: 'chart', position: { x: 0, y: 0, width: 300, height: 200 } };
    expect(await send(widgetRoutes, 'POST', '/api/widgets', { ...widget, userTitle: null, groupId: null })).toBe(200);
    expect(mocks.widgetCreate).toHaveBeenLastCalledWith(expect.objectContaining({ userTitle: null, groupId: null }));
    expect(await send(groupRoutes, 'POST', '/api/groups', { name: 'Red', tradingPair: null, account: null })).toBe(200);
    expect(mocks.groupCreate).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Red', tradingPair: null, account: null }));
  });

  it('still refuses null for required columns', async () => {
    expect(await send(groupRoutes, 'PUT', `/api/groups/${GROUP}`, { name: null })).toBe(422);
    expect(await send(groupRoutes, 'PUT', `/api/groups/${GROUP}`, { color: null })).toBe(422);
    expect(await send(groupRoutes, 'POST', '/api/groups', { name: null })).toBe(422);
    expect(await send(widgetRoutes, 'PUT', `/api/widgets/${WIDGET}`, { isMinimized: null })).toBe(422);
    expect(mocks.widgetUpdate).not.toHaveBeenCalled();
    expect(mocks.groupUpdate).not.toHaveBeenCalled();
    expect(mocks.groupCreate).not.toHaveBeenCalled();
  });
});
