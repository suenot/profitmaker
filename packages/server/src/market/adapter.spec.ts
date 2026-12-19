import { describe, expect, it } from 'vitest';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';
import { tradesSchema, tickerSchema, orderBookSchema, candlesSchema, marketInfoSchema, balancesSchema } from '@profitmaker/types/contract';
import { createDemoProviderFactory } from '../providers/demoProvider';
import { withCentralAccount } from '../providers/centralAccount';
import { fromServerFactory } from './adapter';

/** The ccxt-shape adapter on the demo provider: answers in contract v1. */

const T0 = Date.parse('2026-06-01T12:00:00Z') * US_PER_MS;
const factory = createDemoProviderFactory({ clock: frozenClock(T0), sleep: async () => undefined });
const provider = fromServerFactory(factory, { kind: 'builtin', allExchanges: () => ['binance', 'bybit'] });
const spot = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;

describe('fromServerFactory on the demo provider', () => {
  it('states its capabilities from the factory', () => {
    const caps = provider.capabilities();
    expect(caps).toMatchObject({ exchanges: '*', markets: ['spot', 'futures'], trading: true });
    expect(caps.data.trades).toEqual({ fetch: true, stream: 'push' });
    expect(caps.data.balances).toEqual({ fetch: true, stream: null });
  });

  it('lists exchanges and symbols per market', async () => {
    expect(await provider.exchanges()).toEqual(['binance', 'bybit']);
    const spotSymbols = await provider.symbols('binance', 'spot');
    const futures = await provider.symbols('binance', 'futures');
    expect(spotSymbols).toContain('BTC/USDT');
    expect(spotSymbols.every((s) => !s.includes(':'))).toBe(true);
    expect(futures.every((s) => s.includes(':'))).toBe(true);
  });

  it('answers every fetch in contract v1', async () => {
    expect(tickerSchema.safeParse(await provider.ticker(spot)).success).toBe(true);
    const ob = await provider.orderBook({ ...spot, limit: 5 });
    expect(orderBookSchema.safeParse(ob).success).toBe(true);
    expect(ob.bids).toHaveLength(5);
    expect(ob.ts_us % 1000).toBe(0);
    expect(tradesSchema.safeParse(await provider.trades({ ...spot, limit: 3 })).success).toBe(true);
    const c = await provider.candles({ ...spot, timeframe: '1m', limit: 3 });
    expect(candlesSchema.safeParse(c).success && c.candles.length === 3).toBe(true);
    const info = await provider.marketInfo(spot);
    expect(marketInfoSchema.safeParse(info).success).toBe(true);
    expect(info!.price_step).toBeGreaterThan(0);
  });

  it('streams normalized updates until aborted', async () => {
    const abort = new AbortController();
    const seen: string[] = [];
    for await (const u of provider.stream!({ ...spot, type: 'orderbook' }, abort.signal)) {
      seen.push(u.type);
      expect(orderBookSchema.safeParse(u.data).success).toBe(true);
      if (seen.length === 2) abort.abort();
    }
    expect(seen).toEqual(['orderbook', 'orderbook']);
  });

  it('reads paper balances through the account API', async () => {
    const config = withCentralAccount({ exchangeId: 'binance', apiKey: 'k', secret: 's' }, 'acc-1');
    const b = await provider.account!.balances({ exchange: 'binance', accountId: 'acc-1', config });
    expect(balancesSchema.safeParse(b).success).toBe(true);
    expect(b.account_id).toBe('acc-1');
    expect(b.balances.length).toBeGreaterThan(0);
  });
});
