import { afterEach, describe, expect, it, vi } from 'vitest';
import { Elysia } from 'elysia';
import { apiErrorSchema } from '@profitmaker/types/contract';
import { errorBoundary } from './errorBoundary';

const app = new Elysia()
  .post('/api/v2/echo', ({ body }) => ({ body }))
  .get('/api/v2/mapped', ({ set }) => {
    set.status = 404;
    return { error: { code: 'NOT_FOUND', message: 'exchange account not found', retryable: false } };
  })
  .get('/api/v2/broken', () => {
    throw new Error('duplicate key secret-token');
  })
  .get('/api/broken', () => {
    throw new Error('duplicate key');
  });

async function call(path: string, init: RequestInit = {}) {
  const req = new Request(`http://localhost${path}`, init);
  return errorBoundary(await app.handle(req), req);
}

describe('errorBoundary', () => {
  afterEach(() => vi.restoreAllMocks());

  it('gives a body that is not JSON the contract error (#383)', async () => {
    const res = await call('/api/v2/echo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":' });
    expect(res.status).toBe(400);
    expect(apiErrorSchema.parse(await res.json()).error).toMatchObject({ code: 'BAD_REQUEST', message: 'the body is not valid JSON' });
  });

  it('gives an unknown v2 path the contract error and leaves other paths alone', async () => {
    const res = await call('/api/v2/nope');
    expect(res.status).toBe(404);
    expect(apiErrorSchema.parse(await res.json()).error.code).toBe('NOT_FOUND');
    expect(await (await call('/api/nope')).text()).toBe('NOT_FOUND');
  });

  it('passes on what a route answered itself', async () => {
    expect(await (await call('/api/v2/mapped')).json()).toMatchObject({ error: { message: 'exchange account not found' } });
    expect((await call('/api/v2/echo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
  });

  it('hides what broke, and keeps the caller\'s token out of the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await call('/api/v2/broken', { headers: { authorization: 'Bearer secret-token' } });
    expect(await res.json()).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error.', retryable: false } });
    expect(log.mock.calls.flat().join()).not.toContain('secret-token');
    expect(await (await call('/api/broken')).json()).toEqual({ error: 'Internal server error' });
  });
});
