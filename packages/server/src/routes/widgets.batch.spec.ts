import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PUT /api/widgets/batch (#95): one ownership query and one UPDATE per batch,
 * a size cap, and no db work for ids that cannot match. The db is mocked; the
 * SQL itself is checked against Postgres in batch.pg.spec.ts.
 */

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  from: vi.fn(),
  innerJoin: vi.fn(),
  where: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
  updateWhere: vi.fn(),
  returning: vi.fn(),
  emit: vi.fn(),
}));

vi.mock('../middleware/requireUser', () => ({
  getUserFromRequest: async () => ({ id: 'user-1', email: 'u@example.com', name: null }),
}));

vi.mock('../db', () => ({
  db: {
    select: (...args: unknown[]) => mocks.select(...args),
    update: (...args: unknown[]) => mocks.update(...args),
  },
}));

vi.mock('../services/stateEvents', () => ({
  clientIdFromRequest: () => null,
  emitStateChanged: (...args: unknown[]) => mocks.emit(...args),
}));

const { widgetRoutes, MAX_BATCH_WIDGETS } = await import('./widgets');

const A1 = '11111111-1111-4111-8111-111111111111';
const A2 = '22222222-2222-4222-8222-222222222222';
const B1 = '33333333-3333-4333-8333-333333333333';

async function putBatch(items: unknown[]) {
  const response = await widgetRoutes.handle(
    new Request('http://localhost/api/widgets/batch', {
      method: 'PUT',
      headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ widgets: items }),
    }),
  );
  return { status: response.status, body: await response.json().catch(() => null) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.select.mockReturnValue({ from: mocks.from });
  mocks.from.mockReturnValue({ innerJoin: mocks.innerJoin });
  mocks.innerJoin.mockReturnValue({ where: mocks.where });
  mocks.where.mockResolvedValue([{ id: A1 }, { id: A2 }]);
  mocks.update.mockReturnValue({ set: mocks.set });
  mocks.set.mockReturnValue({ where: mocks.updateWhere });
  mocks.updateWhere.mockReturnValue({ returning: mocks.returning });
  mocks.returning.mockResolvedValue([{ id: A1 }, { id: A2 }]);
});

describe('PUT /api/widgets/batch (#95)', () => {
  it('runs one ownership query and one UPDATE however many widgets move', async () => {
    const { status, body } = await putBatch([
      { id: A1, position: { x: 1 } },
      { id: A2, position: { x: 2 } },
      { id: B1, position: { x: 3 } },
    ]);
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: [{ id: A1 }, { id: A2 }] });
    expect(mocks.select).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.emit).toHaveBeenCalledTimes(2);
  });

  it('skips the db when no id can match a widget', async () => {
    const { status, body } = await putBatch([{ id: 'not-a-uuid', position: { x: 1 } }, { id: A1 }]);
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: [] });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('does not update when the caller owns none of the widgets', async () => {
    mocks.where.mockResolvedValue([]);
    const { body } = await putBatch([{ id: B1, position: { x: 3 } }]);
    expect(body).toEqual({ success: true, data: [] });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it(`refuses more than ${MAX_BATCH_WIDGETS} widgets before touching the db`, async () => {
    const items = Array.from({ length: MAX_BATCH_WIDGETS + 1 }, () => ({ id: A1, position: { x: 0 } }));
    const { status } = await putBatch(items);
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
