import { describe, expect, it } from 'vitest';
import { ContractError } from './errors';
import { HealthTracker } from './health';
import { MarketRegistry } from './registry';
import { caps, fakeProvider } from './testing';

const req = { exchange: 'binance', market: 'spot' as const, dataType: 'ticker' as const };

describe('MarketRegistry.candidates', () => {
  it('filters by exchange, market and data type, then sorts by priority', () => {
    const a = fakeProvider({ id: 'a', priority: 200 });
    const b = fakeProvider({ id: 'b', priority: 50, capabilities: caps({ exchanges: ['bybit'] }) });
    const c = fakeProvider({ id: 'c', priority: 10, capabilities: caps({ markets: ['futures'] }) });
    const d = fakeProvider({ id: 'd', priority: 100 });
    const e = fakeProvider({ id: 'e', priority: 1, capabilities: caps({ data: { orderbook: { fetch: true, stream: null } } }) });
    const r = new MarketRegistry(() => [a, b, c, d, e]);
    expect(r.candidates(req).map((p) => p.id)).toEqual(['d', 'a']);
    expect(r.candidates({ exchange: 'binance', market: 'spot' }).map((p) => p.id)).toEqual(['e', 'd', 'a']);
  });

  it('an exchange that a provider of all does not know is left to the one that names it', () => {
    const all = { ...fakeProvider({ id: 'all', priority: 1 }), knows: (exchange: string) => exchange === 'binance' };
    const r = new MarketRegistry(() => [all, fakeProvider({ id: 'own', priority: 2, capabilities: caps({ exchanges: ['mockex', 'binance'] }) })]);
    expect(r.candidates({ ...req, exchange: 'mockex' }).map((p) => p.id)).toEqual(['own']);
    expect(r.candidates(req).map((p) => p.id)).toEqual(['all', 'own']);
    expect(r.candidates({ ...req, exchange: 'nosuch' })).toEqual([]);
  });

  it('a down provider goes last, not away', () => {
    let now = 0;
    const health = new HealthTracker(() => now);
    const r = new MarketRegistry(() => [fakeProvider({ id: 'fast', priority: 1 }), fakeProvider({ id: 'slow', priority: 2 })], health);
    for (let i = 0; i < 3; i++) health.failure('fast', 'binance', 'TIMEOUT');
    expect(r.candidates(req).map((p) => p.id)).toEqual(['slow', 'fast']);
    now += 60 * 60_000;
    expect(r.candidates(req).map((p) => p.id)).toEqual(['fast', 'slow']);
  });

  it('a pinned provider must exist and serve the request', () => {
    const r = new MarketRegistry(() => [fakeProvider({ id: 'a', capabilities: caps({ exchanges: ['bybit'] }) })]);
    expect(() => r.candidates({ ...req, provider: 'zzz' })).toThrow(ContractError);
    expect(() => r.candidates({ ...req, provider: 'a' })).toThrow(/does not serve/);
    expect(r.candidates({ ...req, exchange: 'bybit', provider: 'a' }).map((p) => p.id)).toEqual(['a']);
  });

  it('a provider that only streams is asked for streams, never for answers or lists', () => {
    const live = fakeProvider({ id: 'live', priority: 1, capabilities: caps({ data: { ticker: { fetch: false, stream: 'push' } } }) });
    const r = new MarketRegistry(() => [live, fakeProvider({ id: 'full', priority: 2 })]);
    expect(r.candidates({ ...req, mode: 'stream' }).map((p) => p.id)).toEqual(['live', 'full']);
    expect(r.candidates(req).map((p) => p.id)).toEqual(['full']);
    expect(r.candidates({ exchange: 'binance', market: 'spot' }).map((p) => p.id)).toEqual(['full']);
    expect(r.candidates({ ...req, mode: 'stream', provider: 'live' }).map((p) => p.id)).toEqual(['live']);
    expect(() => r.candidates({ ...req, provider: 'live' })).toThrow(/does not serve/);
  });
});

describe('MarketRegistry.better', () => {
  it('lists the providers ahead of the current one, down or not', () => {
    const health = new HealthTracker();
    const r = new MarketRegistry(() => ['a', 'b', 'c'].map((id, i) => fakeProvider({ id, priority: i })), health);
    for (let i = 0; i < 3; i++) health.failure('a', 'binance', 'TIMEOUT');
    expect(r.better(req, 'c').map((p) => p.id)).toEqual(['a', 'b']);
    expect(r.better(req, 'a')).toEqual([]);
    expect(r.better(req, 'gone')).toEqual([]);
    expect(r.better({ ...req, provider: 'c' }, 'c')).toEqual([]);
  });
});

describe('MarketRegistry.callOnce', () => {
  it('never fails over: an order must not go out twice', async () => {
    let second = 0;
    const broken = fakeProvider({ id: 'broken', priority: 1 });
    const other = fakeProvider({ id: 'other', priority: 2 });
    const r = new MarketRegistry(() => [broken, other]);
    await expect(
      r.callOnce(req, async (p) => {
        if (p.id === 'other') second++;
        throw new ContractError({ code: 'UPSTREAM_UNAVAILABLE', message: 'timed out', retryable: true });
      }),
    ).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE' } });
    expect(second).toBe(0);
    await expect(r.callOnce(req, async (p) => p.id)).resolves.toEqual({ value: 'broken', provider: 'broken' });
    await expect(new MarketRegistry(() => []).callOnce(req, async () => 1)).rejects.toMatchObject({ body: { code: 'NO_PROVIDER' } });
  });
});

describe('MarketRegistry.call', () => {
  it('fails over on an upstream failure and records health', async () => {
    const broken = fakeProvider({ id: 'broken', priority: 1, onFetch: () => { throw new ContractError({ code: 'UPSTREAM_UNAVAILABLE', message: 'x', retryable: true }); } });
    const good = fakeProvider({ id: 'good', priority: 2 });
    const r = new MarketRegistry(() => [broken, good]);
    const out = await r.call(req, (p) => p.ticker({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }));
    expect(out.provider).toBe('good');
    expect(r.health.of('broken', 'binance').consecutive_failures).toBe(1);
    expect(r.health.of('good', 'binance').status).toBe('ok');
  });

  it('a bad symbol tries the next provider but is not a health failure', async () => {
    const a = fakeProvider({ id: 'a', priority: 1, onFetch: () => { throw Object.assign(new Error('x'), { name: 'BadSymbol' }); } });
    const b = fakeProvider({ id: 'b', priority: 2, onFetch: () => { throw Object.assign(new Error('x'), { name: 'BadSymbol' }); } });
    const r = new MarketRegistry(() => [a, b]);
    await expect(r.call(req, (p) => p.ticker({ exchange: 'binance', market: 'spot', symbol: 'X/Y' }))).rejects.toMatchObject({ body: { code: 'BAD_SYMBOL', provider: 'b' } });
    expect(a.calls).toEqual(['ticker']);
    expect(r.health.of('a', 'binance').consecutive_failures).toBe(0);
  });

  it('access denied stops at once', async () => {
    const a = fakeProvider({ id: 'a', priority: 1, onFetch: () => { throw Object.assign(new Error('x'), { name: 'AuthenticationError' }); } });
    const b = fakeProvider({ id: 'b', priority: 2 });
    const r = new MarketRegistry(() => [a, b]);
    await expect(r.call(req, (p) => p.ticker({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }))).rejects.toMatchObject({ body: { code: 'EXCHANGE_ACCESS_DENIED' } });
    expect(b.calls).toEqual([]);
  });

  it('no candidate: NO_PROVIDER', async () => {
    const r = new MarketRegistry(() => []);
    await expect(r.call(req, async () => 1)).rejects.toMatchObject({ body: { code: 'NO_PROVIDER' } });
  });

  it('info lists providers by priority with health', () => {
    const r = new MarketRegistry(() => [fakeProvider({ id: 'b', priority: 2 }), fakeProvider({ id: 'a', priority: 1 })]);
    expect(r.info().map((p) => [p.id, p.health.status])).toEqual([['a', 'ok'], ['b', 'ok']]);
  });
});
