import { asTsUs, type Order, type Ticker } from '@profitmaker/types/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractError } from '../market/errors';
import type { MarketProvider, StreamUpdate } from '../market/provider';
import { exchangeRole } from './exchanges';

const at = { exchange: 'coinex', market: 'spot', symbol: 'BTC/USDT' };
const account = { exchange: 'coinex', market: 'spot', accountId: 'a1', config: { exchangeId: 'coinex', apiKey: 'k', secret: 's' } };
const ticker = (last: number) => ({ ...at, ts_us: asTsUs(1), last }) as unknown as Ticker;

const roles: Array<{ stop(): Promise<void> }> = [];
afterEach(async () => { for (const role of roles.splice(0)) await role.stop(); });

function setup(over: Partial<MarketProvider>) {
  const provider = { id: 'ccxt', displayName: 'CCXT', kind: 'builtin', priority: 100, ...over } as MarketProvider;
  const role = exchangeRole(provider);
  roles.push(role);
  const keepOpen = vi.fn();
  const call = async (path: string, body: unknown, init: RequestInit = {}) =>
    role.handle(new Request(`http://host${path}`, { method: 'POST', body: JSON.stringify(body), ...init }), { byParent: false, keepOpen });
  return { role, call, keepOpen };
}

describe('the host role exchanges', () => {
  it('calls the method of the provider without the empty fields', async () => {
    const orderBook = vi.fn(async (q: object) => ({ ...q, bids: [], asks: [] }));
    const { call } = setup({ orderBook } as never);
    const res = await call('/exchanges/orderBook', { ...at, limit: null });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...at, bids: [], asks: [] });
    expect(Object.keys(orderBook.mock.calls[0]![0])).toEqual(['exchange', 'market', 'symbol']);
  });

  it('answers null where the provider has nothing', async () => {
    const { call } = setup({ marketInfo: async () => null });
    expect(await (await call('/exchanges/marketInfo', at)).json()).toBeNull();
  });

  it('passes the error of the contract on with its status', async () => {
    const { call } = setup({ ticker: async () => { throw ContractError.of('RATE_LIMITED', 'slow down', { retry_after_ms: 500 }); } });
    const res = await call('/exchanges/ticker', at);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: expect.objectContaining({ code: 'RATE_LIMITED', message: 'slow down', retry_after_ms: 500 }) });
  });

  it.each(['/exchanges/constructor', '/exchanges/exchanges', '/exchanges/', '/exchanges/ledger', '/modules'])('has nothing at %s', async (path) => {
    const { call } = setup({ account: {} } as never);
    const res = await call(path, account);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_SUPPORTED');
  });

  it('gives an order an id and looks for it when the exchange does not answer', async () => {
    const sent: Array<{ client_order_id?: string }> = [];
    const findOrder = vi.fn(async (q: { client_order_id: string }) => ({ id: '7', client_order_id: q.client_order_id }) as Order);
    const placeOrder = vi.fn(async (q: { order: { client_order_id?: string } }) => { sent.push(q.order); throw ContractError.of('TIMEOUT', 'no answer'); });
    const { call } = setup({ account: { placeOrder, findOrder } } as never);
    const order = { symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 1, price: 2 };
    const res = await call('/exchanges/placeOrder', { ...account, exchange: 'binance', order });
    expect(await res.json()).toEqual({ id: '7', client_order_id: sent[0]!.client_order_id });
    expect(sent).toHaveLength(1);
    expect(findOrder.mock.calls[0]![0]).toMatchObject({ exchange: 'binance', symbol: 'BTC/USDT', config: account.config });
  });

  it.each(['placeOrder', 'transfer'])('tells that a %s without an answer may have happened', async (method) => {
    const lost = async () => { throw ContractError.of('TIMEOUT', 'no answer'); };
    const { call } = setup({ account: { placeOrder: lost, transfer: lost } } as never);
    const res = await call(`/exchanges/${method}`, { ...account, exchange: 'nokeeper', order: { symbol: 'BTC/USDT' } });
    expect(await res.json()).toEqual({ error: expect.objectContaining({ outcome: 'unknown', retryable: false }) });
  });

  it('streams one update a line and ends with the error', async () => {
    const { call, keepOpen } = setup({
      async *stream(): AsyncIterable<StreamUpdate> {
        yield { type: 'ticker', data: ticker(1) };
        yield { type: 'ticker', data: ticker(2) };
        throw ContractError.of('UPSTREAM_UNAVAILABLE', 'the socket closed');
      },
    });
    const res = await call('/exchanges/stream', { ...at, type: 'ticker' });
    expect(keepOpen).toHaveBeenCalledOnce();
    const got = (await res.text()).trimEnd().split('\n').map((l) => JSON.parse(l) as { type: string; data: Record<string, unknown> });
    expect(got.map((u) => u.type)).toEqual(['ticker', 'ticker', 'error']);
    expect(got[1]!.data.last).toBe(2);
    expect(got[2]!.data).toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', message: 'the socket closed' });
  });

  it('stops the stream of the provider when the parent goes away or the host stops', async () => {
    const ended: string[] = [];
    const { role, call } = setup({
      async *stream(q, signal): AsyncIterable<StreamUpdate> {
        try {
          yield { type: 'ticker', data: ticker(1) };
          if (!signal.aborted) await new Promise((done) => signal.addEventListener('abort', done));
        } finally {
          ended.push(q.symbol);
        }
      },
    });
    const first = (await call('/exchanges/stream', { ...at, type: 'ticker' })).body!.getReader();
    await first.read();
    await first.cancel();
    const second = (await call('/exchanges/stream', { ...at, symbol: 'ETH/USDT', type: 'ticker' })).body!.getReader();
    await second.read();
    await role.stop();
    await vi.waitFor(() => expect(ended).toEqual(['BTC/USDT', 'ETH/USDT']));
  });

  it('waits for a running call when it stops', async () => {
    let answer: ((order: Order) => void) | undefined;
    const { role, call } = setup({ account: { cancelOrder: () => new Promise<Order>((done) => { answer = done; }) } } as never);
    const cancelled = call('/exchanges/cancelOrder', account);
    await vi.waitFor(() => expect(answer).toBeDefined());
    let stopped = false;
    const stop = role.stop().then(() => { stopped = true; });
    await new Promise((done) => setTimeout(done, 10));
    expect(stopped).toBe(false);
    answer!({ id: '1' } as Order);
    await stop;
    expect(await (await cancelled).json()).toEqual({ id: '1' });
  });

  it('goes on after an error nobody caught, and does not log its text', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { role } = setup({});
    expect(role.survives(new TypeError('https://exchange/?signature=abc'))).toBe(true);
    expect(log.mock.calls.flat().join(' ')).toBe('[exchanges] nobody caught an error: TypeError');
    log.mockRestore();
  });
});
