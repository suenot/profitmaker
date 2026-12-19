import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUserFromRequest: vi.fn(),
  select: vi.fn(),
  from: vi.fn(),
  where: vi.fn(),
  innerJoin: vi.fn(),
  joinWhere: vi.fn(),
  insert: vi.fn(),
  values: vi.fn(),
  returning: vi.fn(),
  onConflictDoUpdate: vi.fn(),
}));

vi.mock('../middleware/requireUser', () => ({
  getUserFromRequest: (request: Request) => mocks.getUserFromRequest(request),
}));

vi.mock('../db', () => ({
  db: {
    select: (...args: unknown[]) => mocks.select(...args),
    insert: (...args: unknown[]) => mocks.insert(...args),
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
  mocks.select.mockReturnValue({ from: mocks.from });
  mocks.from.mockReturnValue({ where: mocks.where, innerJoin: mocks.innerJoin });
  mocks.where.mockResolvedValue([]);
  mocks.innerJoin.mockReturnValue({ where: mocks.joinWhere });
  mocks.joinWhere.mockResolvedValue([]);
  mocks.insert.mockReturnValue({ values: mocks.values });
  mocks.values.mockReturnValue({ returning: mocks.returning, onConflictDoUpdate: mocks.onConflictDoUpdate });
  mocks.onConflictDoUpdate.mockResolvedValue([]);
  mocks.returning.mockResolvedValue([{ settings: { a: 1 } }]);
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
    mocks.where.mockResolvedValueOnce([{
      key: 'builtinWidgets.disabled',
      value: ['chart'],
    }]);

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
    expect(mocks.insert).not.toHaveBeenCalled();

    const get = await call('GET', WIDGET);
    expect(get).toEqual({ status: 404, body: { error: 'Widget not found' } });
  });

  it('stores settings for a widget on the caller\'s dashboard', async () => {
    mocks.joinWhere.mockResolvedValue([{ id: WIDGET }]);
    const put = await call('PUT', WIDGET);
    expect(put).toEqual({ status: 200, body: { success: true, data: { a: 1 } } });
    expect(mocks.values).toHaveBeenCalledWith({ widgetId: WIDGET, userId: 'user-1', settings: { a: 1 } });
  });

  it('rejects a malformed widget id before touching the database', async () => {
    const put = await call('PUT', 'not-a-uuid');
    expect(put.status).toBe(422);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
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
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.values).toHaveBeenCalledWith([
      { userId: 'user-1', key: 'theme', value: 'light' },
      { userId: 'user-1', key: 'layout', value: { a: 1 } },
    ]);
    expect(mocks.onConflictDoUpdate).toHaveBeenCalledTimes(1);
  });

  it('refuses more than 100 keys before touching the db', async () => {
    const settings = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, i]));
    const { status } = await putBulk(settings);
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});
