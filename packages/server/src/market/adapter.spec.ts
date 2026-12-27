import { describe, expect, it } from 'vitest';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';
import { asTsUs, tradesSchema, tickerSchema, orderBookSchema, candlesSchema, marketInfoSchema, balancesSchema } from '@profitmaker/types/contract';
import { createDemoProviderFactory } from '../providers/demoProvider';
import { withCentralAccount } from '../providers/centralAccount';
import { fromServerFactory, nativeOrders } from './adapter';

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

  it('keeps trigger orders and attached take profit and stop loss where the exchange can (contract 1.9.0)', async () => {
    const config = withCentralAccount({ exchangeId: 'binance', apiKey: 'k', secret: 's' }, 'acc-tr');
    const req = { exchange: 'binance', accountId: 'acc-tr', config } as const;
    const info = await provider.marketInfo(spot);
    expect(info).toMatchObject({ trigger_orders: true, attached_tp_sl: true });
    const t = await provider.ticker(spot);
    const up = Math.round(t.ask! * 1.05);
    const down = Math.round(t.bid! * 0.95);
    const stop = await provider.account!.placeOrder!({ ...req, order: { symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.01, trigger_price: up, trigger_when: 'above' } });
    expect(stop).toMatchObject({ status: 'open', trigger_price: up });
    // A buy that fires below goes as ccxt's take profit trigger: the paper account fires it when the ask falls to it.
    const dip = await provider.account!.placeOrder!({ ...req, order: { symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.01, trigger_price: down, trigger_when: 'below' } });
    expect(dip).toMatchObject({ status: 'open', trigger_price: down });
    const entry = await provider.account!.placeOrder!({ ...req, order: { symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.01, take_profit: { trigger_price: up }, stop_loss: { trigger_price: down } } });
    expect(entry).toMatchObject({ status: 'closed', take_profit_price: up, stop_loss_price: down });
    const open = await provider.account!.orders({ ...req, symbol: 'BTC/USDT', status: 'open' });
    expect(open.orders.filter((o) => o.side === 'sell').map((o) => o.trigger_price)).toEqual([up, down]);
  });

  it('refuses native triggers on an exchange without them, before anything is sent', async () => {
    const bare = fromServerFactory(
      {
        ...factory,
        create: async (cfg) => {
          const inst = await factory.create(cfg);
          const wrapped = Object.create(inst);
          wrapped.getCapabilities = async () => ({ ...(await inst.getCapabilities()), has: { createOrder: true } });
          return wrapped;
        },
      },
      { kind: 'builtin', allExchanges: () => ['binance'] },
    );
    const config = withCentralAccount({ exchangeId: 'binance', apiKey: 'k', secret: 's' }, 'acc-bare');
    const req = { exchange: 'binance', accountId: 'acc-bare', config } as const;
    expect(await bare.marketInfo(spot)).toMatchObject({ trigger_orders: false, attached_tp_sl: false });
    // The paper account starts with a history of its own: nothing is added to it.
    const before = (await bare.account!.orders({ ...req, symbol: 'BTC/USDT', status: 'all' })).orders.length;
    await expect(bare.account!.placeOrder!({ ...req, order: { symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.01, trigger_price: 1_000_000, trigger_when: 'above' } })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(bare.account!.placeOrder!({ ...req, order: { symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.01, stop_loss: { trigger_price: 1 } } })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    expect((await bare.account!.orders({ ...req, symbol: 'BTC/USDT', status: 'all' })).orders).toHaveLength(before);
  });

  describe('on a provider that knows what the exchange keeps for a market (#315)', () => {
    /** The demo account behind another instance: `sent` holds the parameters of its orders. */
    function known(native: { trigger_orders: boolean; attached_tp_sl: boolean }) {
      const sent: Record<string, unknown>[] = [];
      const asked: string[] = [];
      const provider = fromServerFactory(
        {
          ...factory,
          create: async (cfg) => {
            const inst = await factory.create(cfg);
            const wrapped = Object.create(inst);
            wrapped.nativeOrders = async (symbol: string) => {
              asked.push(symbol);
              return native;
            };
            const createOrder = async (symbol: string, type: string, side: string, amount: number, price?: number, params: Record<string, unknown> = {}) => {
              sent.push(params);
              return { id: '1', symbol, type, side, amount, price, filled: 0, status: 'open', timestamp: T0 / 1000 };
            };
            wrapped.trading = Object.assign(Object.create(inst.trading ?? null), { createOrder });
            return wrapped;
          },
        },
        { kind: 'builtin', allExchanges: () => ['binance', 'htx'] },
      );
      return { provider, sent, asked };
    }
    const account = (exchange: string) => ({ exchange, accountId: 'acc-known', config: withCentralAccount({ exchangeId: exchange, apiKey: 'k', secret: 's' }, 'acc-known') });
    const buy = { symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.01 } as const;

    it('states it for the market, whatever ccxt says of the exchange', async () => {
      const { provider, asked } = known({ trigger_orders: true, attached_tp_sl: false });
      expect(await provider.marketInfo(spot)).toMatchObject({ trigger_orders: true, attached_tp_sl: false });
      expect(asked).toEqual(['BTC/USDT']);
    });

    it('sends only what the exchange keeps', async () => {
      const { provider, sent } = known({ trigger_orders: true, attached_tp_sl: false });
      await expect(provider.account!.placeOrder!({ ...account('binance'), order: { ...buy, stop_loss: { trigger_price: 1 } } })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      expect(sent).toEqual([]);
      await provider.account!.placeOrder!({ ...account('binance'), order: { ...buy, trigger_price: 1_000_000, trigger_when: 'above' } });
      expect(sent).toEqual([{ stopLossPrice: 1_000_000 }]);
    });

    it.each([
      ['opens', undefined, 'open'],
      ['closes', true, 'close'],
    ])('a trigger order of a coin-margined HTX contract %s a position as asked', async (_, reduce_only, offset) => {
      const { provider, sent } = known({ trigger_orders: true, attached_tp_sl: false });
      await provider.account!.placeOrder!({ ...account('htx'), market: 'futures', order: { ...buy, symbol: 'BTC/USD:BTC', amount: 1, trigger_price: 1_000_000, trigger_when: 'above', reduce_only } });
      expect(sent).toMatchObject([{ offset }]);
    });
  });


  it('ends a live stream and disposes its instance when the registration is removed (#453)', async () => {
    const removed = new AbortController();
    let disposed = 0;
    const provider = fromServerFactory(
      {
        id: 'mod',
        displayName: 'Module provider',
        supportedExchanges: ['binance'],
        priority: 150,
        create: async () =>
          ({
            supportsWatch: () => true,
            watch: () => new Promise(() => undefined),
            dispose: () => {
              disposed += 1;
            },
          }) as never,
      },
      { kind: 'module', moduleId: 'mod', allExchanges: () => ['binance'], removed: removed.signal },
    );
    expect(provider.removed).toBe(removed.signal);
    const abort = new AbortController();
    const next = provider.stream!({ ...spot, type: 'ticker' }, abort.signal)[Symbol.asyncIterator]().next();
    await Promise.resolve();
    removed.abort();
    await expect(next).resolves.toEqual({ done: true, value: undefined });
    expect(disposed).toBe(1);
  });

  it('does not look for an order where the exchange keeps no client order id (#356)', async () => {
    const config = withCentralAccount({ exchangeId: 'deribit', apiKey: 'k', secret: 's' }, 'acc-find');
    const look = { exchange: 'deribit', accountId: 'acc-find', config, symbol: 'BTC/USDT', client_order_id: 'a', since_us: asTsUs(T0) } as const;
    await expect(provider.account!.findOrder!(look)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
  });

  it('reads native abilities from ccxt has', () => {
    expect(nativeOrders({ createStopLossOrder: true, createTakeProfitOrder: 'emulated', createOrderWithTakeProfitAndStopLoss: false })).toEqual({ trigger_orders: true, attached_tp_sl: false });
    expect(nativeOrders(undefined)).toEqual({ trigger_orders: false, attached_tp_sl: false });
  });
});
