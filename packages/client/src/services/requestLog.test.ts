import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ENTRIES,
  clearRequestLog,
  flushRequestLog,
  getRequestLog,
  installFetchLog,
  redactUrl,
  subscribeRequestLog,
} from './requestLog';

const host = (impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) => ({ fetch: vi.fn(impl) });

describe('REST request log (#36)', () => {
  afterEach(() => clearRequestLog());

  it('records method, URL, status and an integer µs duration, and returns the response untouched', async () => {
    const response = new Response('{}', { status: 201 });
    const h = host(async () => response);
    installFetchLog(h);
    const listener = vi.fn();
    const off = subscribeRequestLog(listener);

    expect(await h.fetch('https://api.test/v1/orders', { method: 'post' })).toBe(response);
    flushRequestLog();
    off();

    const [entry] = getRequestLog();
    expect(entry).toMatchObject({ method: 'POST', url: 'https://api.test/v1/orders', status: 201, ok: true });
    expect(Number.isInteger(entry.duration_us)).toBe(true);
    expect(entry.duration_us).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(entry.started_us)).toBe(true);
    expect(entry.started_us % 1_000).toBe(0);
    expect(listener).toHaveBeenCalled();
  });

  it('records failures, rethrows them, and wraps a host only once', async () => {
    const h = host(async () => {
      throw new TypeError('Failed to fetch');
    });
    installFetchLog(h);
    const wrapped = h.fetch;
    installFetchLog(h);
    expect(h.fetch).toBe(wrapped);

    await expect(h.fetch('/api/x')).rejects.toThrow('Failed to fetch');
    expect(getRequestLog()).toHaveLength(1);
    expect(getRequestLog()[0]).toMatchObject({ method: 'GET', error: 'Failed to fetch' });
    expect(getRequestLog()[0].status).toBeUndefined();
  });

  it('shows a request as pending until it settles', async () => {
    let finish!: (r: Response) => void;
    const h = host(() => new Promise<Response>((resolve) => (finish = resolve)));
    installFetchLog(h);
    const pending = h.fetch(new Request('https://api.test/slow', { method: 'DELETE' }));
    expect(getRequestLog()[0]).toMatchObject({ method: 'DELETE', url: 'https://api.test/slow' });
    expect(getRequestLog()[0].duration_us).toBeUndefined();
    finish(new Response(null, { status: 500 }));
    await pending;
    expect(getRequestLog()[0]).toMatchObject({ status: 500, ok: false });
  });

  it('keeps only the last MAX_ENTRIES requests', async () => {
    const h = host(async () => new Response(null));
    installFetchLog(h);
    for (let i = 0; i < MAX_ENTRIES + 5; i++) await h.fetch(`https://api.test/${i}`);
    const log = getRequestLog();
    expect(log).toHaveLength(MAX_ENTRIES);
    expect(log[0].url).toBe('https://api.test/5');
    expect(log[log.length - 1].url).toBe(`https://api.test/${MAX_ENTRIES + 4}`);
  });

  it('masks secret query values and URL credentials', () => {
    expect(redactUrl('https://x.test/a?symbol=BTC&apiKey=abc&token=t1')).toBe('https://x.test/a?symbol=BTC&apiKey=***&token=***');
    expect(redactUrl('https://user:pw@x.test/a')).toBe('https://x.test/a');
    expect(redactUrl('/api/ticker?symbol=BTC')).toBe('/api/ticker?symbol=BTC');
  });
});
