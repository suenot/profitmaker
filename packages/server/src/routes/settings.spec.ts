import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUserFromRequest: vi.fn(),
  get: vi.fn(),
  owns: vi.fn(),
  putWidget: vi.fn(),
  getWidget: vi.fn(),
  putMany: vi.fn(),
}));

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getUserFromRequest: (request: Request) => mocks.getUserFromRequest(request),
}));

vi.mock('../db', () => ({
  repos: {
    widgets: { owns: (...args: unknown[]) => mocks.owns(...args) },
    settings: {
      get: (...args: unknown[]) => mocks.get(...args),
      getWidget: (...args: unknown[]) => mocks.getWidget(...args),
      putWidget: (...args: unknown[]) => mocks.putWidget(...args),
      putMany: (...args: unknown[]) => mocks.putMany(...args),
    },
  },
}));

vi.mock('../services/stateEvents', () => ({
  clientIdFromRequest: () => null,
  emitStateChanged: vi.fn(),
}));

const { settingsRoutes } = await import('./settings');

async function getSetting(key: string) {
  const response = await settingsRoutes.handle(
    new Request(`http://localhost/api/settings/${encodeURIComponent(key)}`, {
      headers: { Authorization: 'Bearer test' },
    }),
  );
  return {
    status: response.status,
    body: await response.json(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUserFromRequest.mockResolvedValue({ id: 'user-1', email: 'user@example.com', name: null });
  mocks.get.mockResolvedValue(null);
  mocks.owns.mockResolvedValue(false);
  mocks.getWidget.mockResolvedValue(null);
  mocks.putWidget.mockResolvedValue({ row: { settings: { a: 1 } }, created: true });
  mocks.putMany.mockResolvedValue(undefined);
});

describe('GET /api/settings/:key', () => {
  it('returns the effective default for an optional setting with no stored row', async () => {
    const result = await getSetting('builtinWidgets.disabled');

    expect(result).toEqual({
      status: 200,
      body: {
        success: true,
        data: { key: 'builtinWidgets.disabled', value: [] },
      },
    });
  });

  it('returns the effective default for modules.disabled with no stored row', async () => {
    const result = await getSetting('modules.disabled');

    expect(result).toEqual({
      status: 200,
      body: {
        success: true,
        data: { key: 'modules.disabled', value: [] },
      },
    });
  });

  it('prefers a stored value over the optional setting default', async () => {
    mocks.get.mockResolvedValueOnce({
      key: 'builtinWidgets.disabled',
      value: ['chart'],
    });

    const result = await getSetting('builtinWidgets.disabled');

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      success: true,
      data: { key: 'builtinWidgets.disabled', value: ['chart'] },
    });
  });

  it('keeps returning 404 for an unknown setting with no stored row', async () => {
    const result = await getSetting('unknown.setting');

    expect(result).toEqual({
      status: 404,
      body: { error: 'Setting not found' },
    });
  });
});

// #93: widget settings are scoped to widgets on the caller's own dashboards.
describe('/api/settings/widget/:widgetId', () => {
  const WIDGET = '11111111-2222-4333-8444-555555555555';

  async function call(method: 'GET' | 'PUT', widgetId: string) {
    const response = await settingsRoutes.handle(
      new Request(`http://localhost/api/settings/widget/${widgetId}`, {
        method,
        headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
        ...(method === 'PUT' ? { body: JSON.stringify({ settings: { a: 1 } }) } : {}),
      }),
    );
    return { status: response.status, body: await response.json().catch(() => null) };
  }

  it('answers 404 and writes nothing for a widget the caller does not own', async () => {
    const put = await call('PUT', WIDGET);
    expect(put).toEqual({ status: 404, body: { error: 'Widget not found' } });
    expect(mocks.putWidget).not.toHaveBeenCalled();

    const get = await call('GET', WIDGET);
    expect(get).toEqual({ status: 404, body: { error: 'Widget not found' } });
  });

  it('stores settings for a widget on the caller\'s dashboard', async () => {
    mocks.owns.mockResolvedValue(true);
    const put = await call('PUT', WIDGET);
    expect(put).toEqual({ status: 200, body: { success: true, data: { a: 1 } } });
    expect(mocks.owns).toHaveBeenCalledWith('user-1', WIDGET);
    expect(mocks.putWidget).toHaveBeenCalledWith(WIDGET, 'user-1', { a: 1 });
  });

  it('rejects a malformed widget id before touching the database', async () => {
    const put = await call('PUT', 'not-a-uuid');
    expect(put.status).toBe(422);
    expect(mocks.owns).not.toHaveBeenCalled();
    expect(mocks.putWidget).not.toHaveBeenCalled();
  });
});

describe('PUT /api/settings bulk (#95)', () => {
  async function putBulk(settings: Record<string, unknown>) {
    const response = await settingsRoutes.handle(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings }),
      }),
    );
    return { status: response.status, body: await response.json().catch(() => null) };
  }

  it('writes every key in one upsert statement', async () => {
    const { status, body } = await putBulk({ theme: 'light', layout: { a: 1 } });
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { theme: 'light', layout: { a: 1 } } });
    expect(mocks.putMany).toHaveBeenCalledTimes(1);
    expect(mocks.putMany).toHaveBeenCalledWith('user-1', [
      ['theme', 'light'],
      ['layout', { a: 1 }],
    ]);
  });

  it('refuses more than 100 keys before touching the db', async () => {
    const settings = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, i]));
    const { status } = await putBulk(settings);
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
    expect(mocks.putMany).not.toHaveBeenCalled();
  });
});
