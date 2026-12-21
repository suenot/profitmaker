import { describe, expect, it } from 'vitest';
import { frozenClock, US_PER_MS, type DemoClock } from '@profitmaker/demo-exchange';
import type { ProviderRequestConfig, ServerProviderInstance, ServerProviderTrading } from '@profitmaker/types';
import {
  abortableSleep,
  createDemoProviderFactory,
  DEMO_PROVIDER_ID,
  STREAM_BOOK_DEPTH,
  STREAM_FIRST_TRADES,
  WATCH_INTERVAL_MS,
  type DemoSleep,
} from './demoProvider';
import { withCentralAccount } from './centralAccount';
import { BUILTIN_PROVIDER_PRIORITY } from './registry';

/**
 * The demo provider (#201): the invented market and the paper account of
 * @profitmaker/demo-exchange behind the server provider contract, in ccxt
 * shapes. Clocks and stream pacing are injected, so nothing here waits.
 */

const T0 = Date.parse('2026-06-01T12:00:00Z') * US_PER_MS;
const T0_MS = T0 / US_PER_MS;
const SPOT: ProviderRequestConfig = { exchangeId: 'binance', apiKey: 'alice' };
const SWAP: ProviderRequestConfig = { exchangeId: 'binance', apiKey: 'alice', marketType: 'swap' };

function frozenFactory(seed?: number, sleep?: DemoSleep) {
  return createDemoProviderFactory({ clock: frozenClock(T0), ...(seed === undefined ? {} : { seed }), ...(sleep ? { sleep } : {}) });
}

/** A clock the test moves by hand. */
function manualClock(startUs = T0) {
  let now = startUs;
  const clock: DemoClock = { nowUs: () => now, frozen: false };
  return { clock, advance: (us: number) => { now += us; } };
}

/** Stream pacing without waiting: records each pause, then runs the hook (which may move a clock). */
function recordingSleep(onPause?: (ms: number) => void | Promise<void>) {
  const pauses: number[] = [];
  const sleep: DemoSleep = async (ms, signal) => {
    if (signal.aborted) throw new Error('Provider instance disposed');
    pauses.push(ms);
    await onPause?.(ms);
  };
  return { pauses, sleep };
}

function trading(instance: ServerProviderInstance): ServerProviderTrading {
  if (!instance.trading) throw new Error('demo instance has no trading');
  return instance.trading;
}

async function marketSnapshot(instance: ServerProviderInstance) {
  return {
    ticker: await instance.fetchTicker('BTC/USDT'),
    book: await instance.fetchOrderBook('ETH/USDT', 10),
    trades: await instance.fetchTrades('SOL/USDT', undefined, 20),
    candles: await instance.fetchOHLCV('BTC/USDT:USDT', '1h', undefined, 5),
    capabilities: await instance.getCapabilities(),
    market: await instance.getMarket('BTC/USDT:USDT'),
    stats: await instance.fetchFuturesStats?.('ETH/USDT:USDT'),
  };
}

describe('demo provider factory', () => {
  it('is a built-in provider for every exchange', () => {
    const factory = createDemoProviderFactory();
    expect(factory).toMatchObject({ id: DEMO_PROVIDER_ID, supportedExchanges: '*', priority: BUILTIN_PROVIDER_PRIORITY });
    expect(DEMO_PROVIDER_ID).toBe('demo');
  });

  it('refuses an exchange id the venue cannot name', () => {
    expect(() => createDemoProviderFactory().create({ exchangeId: 'bin ance' })).toThrow(expect.objectContaining({ name: 'BadRequest' }));
  });
});

describe('demo market data', () => {
  it('answers the same JSON for the same clock and seed', async () => {
    const first = await marketSnapshot(frozenFactory(7).create(SPOT));
    const second = await marketSnapshot(frozenFactory(7).create({ exchangeId: 'binance' }));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    const otherSeed = await marketSnapshot(frozenFactory(8).create(SPOT));
    expect(otherSeed.ticker).not.toEqual(first.ticker);
  });

  it('repeats paper trading on a frozen clock, ids included', async () => {
    const run = async () => {
      const t = trading(frozenFactory(7).create(SPOT));
      const order = await t.createOrder('BTC/USDT', 'market', 'buy', 0.01);
      return { order, trades: await t.fetchMyTrades(), ledger: await t.fetchLedger('usdt') };
    };
    const first = await run();
    expect((first.order as any).id).toMatch(/^\d+$/);
    expect(JSON.stringify(await run())).toBe(JSON.stringify(first));
  });

  it('uses ccxt shapes with ms timestamps and ISO datetimes', async () => {
    const instance = frozenFactory().create(SPOT);
    const ticker: any = await instance.fetchTicker('BTC/USDT');
    expect(ticker).toMatchObject({ symbol: 'BTC/USDT', timestamp: T0_MS, datetime: '2026-06-01T12:00:00.000Z', info: {} });
    expect(ticker.bid).toBeLessThan(ticker.ask);
    expect(ticker.last).toBe(ticker.close);

    const book: any = await instance.fetchOrderBook('BTC/USDT', 5);
    expect(book.bids).toHaveLength(5);
    expect(book.bids[0]).toEqual([ticker.bid, ticker.bidVolume]);
    expect(book.asks[0]).toEqual([ticker.ask, ticker.askVolume]);
    for (let n = 1; n < 5; n++) {
      expect(book.bids[n][0]).toBeLessThan(book.bids[n - 1][0]);
      expect(book.asks[n][0]).toBeGreaterThan(book.asks[n - 1][0]);
    }

    const trades = (await instance.fetchTrades('BTC/USDT', undefined, 50)) as any[];
    expect(trades).toHaveLength(50);
    for (const [n, trade] of trades.entries()) {
      expect(trade).toMatchObject({ symbol: 'BTC/USDT', fees: [], info: {} });
      expect(trade.timestamp).toBeLessThanOrEqual(T0_MS);
      expect(trade.datetime).toBe(new Date(trade.timestamp).toISOString());
      if (n > 0) expect(trade.timestamp).toBeGreaterThanOrEqual(trades[n - 1].timestamp);
    }

    const candles = (await instance.fetchOHLCV('BTC/USDT', '1m', undefined, 3)) as number[][];
    expect(candles).toHaveLength(3);
    for (const candle of candles) {
      expect(candle).toHaveLength(6);
      expect(candle[0]! % 60_000).toBe(0);
    }
    expect(candles.at(-1)![0]).toBe(T0_MS);
  });

  it('reads fetchTrades since in ms and refuses a time that is not a number', async () => {
    const instance = frozenFactory().create(SPOT);
    const since = T0_MS - 5_000;
    const trades = (await instance.fetchTrades('BTC/USDT', since, 1000)) as any[];
    expect(trades.length).toBeGreaterThan(0);
    for (const trade of trades) expect(trade.timestamp).toBeGreaterThanOrEqual(since);
    await expect(instance.fetchTrades('BTC/USDT', Number.NaN)).rejects.toMatchObject({ name: 'BadRequest' });
  });

  it('reports what the venue can do', async () => {
    const spot = frozenFactory().create(SPOT);
    const capabilities = await spot.getCapabilities();
    expect(capabilities.has).toMatchObject({
      spot: true, swap: true, future: true, margin: false, option: false,
      createOrder: true, fetchPositions: true, setLeverage: true, transfer: true,
      watchTicker: true, watchOrderBook: true, watchTrades: true, watchOHLCV: true, watchBalance: true,
      watchOrders: false, watchMyTrades: false, watchPositions: false, fetchFundingRateHistory: false,
    });
    expect(capabilities.symbols).toEqual([...capabilities.symbols].sort());
    expect(capabilities.symbols).toEqual(expect.arrayContaining(['BTC/USDT', 'BTC/USDT:USDT', 'ETH/BTC']));
    expect(capabilities.markets).toEqual(capabilities.symbols);
    expect(capabilities.timeframes).toEqual(expect.arrayContaining(['1m', '1h', '1d']));
    const btc: any = await spot.getMarket('BTC/USDT');
    expect(capabilities.fees).toEqual({ trading: { tierBased: false, percentage: true, maker: btc.maker, taker: btc.taker } });
  });

  it('describes markets like ccxt and answers null for a symbol it cannot list', async () => {
    const instance = frozenFactory().create(SPOT);
    const perp: any = await instance.getMarket('BTC/USDT:USDT');
    expect(perp).toMatchObject({
      symbol: 'BTC/USDT:USDT', base: 'BTC', quote: 'USDT', settle: 'USDT', type: 'swap',
      spot: false, swap: true, future: false, contract: true, linear: true, inverse: false, contractSize: 1,
    });
    expect(perp.limits.leverage).toEqual({ min: 1, max: expect.any(Number) });
    expect(perp.precision.price).toBeGreaterThan(0);
    const spot: any = await instance.getMarket('ETH/BTC');
    expect(spot).toMatchObject({ type: 'spot', spot: true, contract: false, linear: undefined, contractSize: undefined });
    const dated: any = await instance.getMarket('BTC/USDT:USDT-260925');
    expect(dated).toMatchObject({ type: 'future', future: true });
    expect(dated.expiryDatetime).toBe(new Date(dated.expiry).toISOString());
    // Any well-formed linear symbol gets an invented market; inverse contracts and malformed symbols do not.
    expect(((await instance.getMarket('PEPE/USDT')) as any)?.symbol).toBe('PEPE/USDT');
    expect(await instance.getMarket('BTC/USD:BTC')).toBeNull();
    expect(await instance.getMarket('btc-usdt')).toBeNull();
    await expect(instance.fetchTicker('BTC/BTC')).rejects.toMatchObject({ name: 'BadSymbol' });
  });

  it('reports futures statistics with times in µs', async () => {
    const stats = await frozenFactory().create(SPOT).fetchFuturesStats?.('BTC/USDT:USDT');
    expect(stats).toMatchObject({ symbol: 'BTC/USDT:USDT', kind: 'swap', asOfUs: T0, unsupported: [], failed: [] });
    expect(stats?.nextFundingUs).toBeGreaterThan(T0);
  });
});

describe('demo paper trading', () => {
  it('keeps one paper account per exchange and API key across instances', async () => {
    const factory = frozenFactory();
    const btcTotal = async (config: ProviderRequestConfig) => ((await factory.create(config).fetchBalance()) as any).BTC?.total ?? 0;
    const before = await btcTotal(SPOT);
    const order: any = await trading(factory.create(SPOT)).createOrder('BTC/USDT', 'market', 'buy', 0.01);
    expect(order).toMatchObject({ symbol: 'BTC/USDT', type: 'market', side: 'buy', status: 'closed', filled: 0.01, remaining: 0 });
    expect(order.price).toBe(order.average);
    expect(order.fees).toEqual([order.fee]);
    expect(await btcTotal(SPOT)).toBeCloseTo(before + 0.01, 8);
    expect(await btcTotal({ exchangeId: 'binance', apiKey: 'bob' })).toBe(before);
    expect(await btcTotal({ exchangeId: 'bybit', apiKey: 'alice' })).toBe(before);
  });

  it('tells paper accounts apart by the key, the secret and the passphrase together', async () => {
    const factory = frozenFactory();
    const btcTotal = async (config: ProviderRequestConfig) => ((await factory.create(config).fetchBalance()) as any).BTC?.total ?? 0;
    const carol: ProviderRequestConfig = { exchangeId: 'binance', apiKey: 'carol', secret: 'one' };
    const before = await btcTotal(carol);
    await trading(factory.create(carol)).createOrder('BTC/USDT', 'market', 'buy', 0.01);
    expect(await btcTotal(carol)).toBeCloseTo(before + 0.01, 8);
    expect(await btcTotal({ ...carol, secret: 'two' })).toBe(before);
    expect(await btcTotal({ ...carol, password: 'phrase' })).toBe(before);
    expect(await btcTotal({ exchangeId: 'binance', apiKey: 'carol' })).toBe(before);
  });

  it('names a paper account by its central account id, apart from the same keys sent inline', async () => {
    const factory = frozenFactory();
    const btcTotal = async (config: ProviderRequestConfig) => ((await factory.create(config).fetchBalance()) as any).BTC?.total ?? 0;
    const readKeys: ProviderRequestConfig = { exchangeId: 'binance', apiKey: 'dave-read', secret: 'r' };
    const tradeKeys: ProviderRequestConfig = { exchangeId: 'binance', apiKey: 'dave-trade', secret: 't' };
    const before = await btcTotal(withCentralAccount(readKeys, 'acc-1'));
    await trading(factory.create(withCentralAccount(tradeKeys, 'acc-1'))).createOrder('BTC/USDT', 'market', 'buy', 0.01);
    // The read keys of the same central account see the trade.
    expect(await btcTotal(withCentralAccount(readKeys, 'acc-1'))).toBeCloseTo(before + 0.01, 8);
    // The same keys sent inline, another central account, or a JSON copy of the config
    // (the mark does not survive it) reach other paper accounts.
    expect(await btcTotal(tradeKeys)).toBe(before);
    expect(await btcTotal(withCentralAccount(tradeKeys, 'acc-2'))).toBe(before);
    expect(await btcTotal(JSON.parse(JSON.stringify(withCentralAccount(tradeKeys, 'acc-1'))))).toBe(before);
  });

  it('places, lists and cancels limit orders with their options', async () => {
    const instance = frozenFactory().create(SPOT);
    const ticker: any = await instance.fetchTicker('BTC/USDT');
    const price = Math.floor(ticker.bid / 2);
    const order: any = await trading(instance).createOrder('BTC/USDT', 'limit', 'buy', 0.001, price, {
      timeInForce: 'gtc', postOnly: true, clientOrderId: 'my-order-1',
    });
    expect(order).toMatchObject({ status: 'open', price, postOnly: true, timeInForce: 'GTC', clientOrderId: 'my-order-1', filled: 0 });
    expect(order.lastTradeTimestamp).toBeUndefined();
    const open = (await trading(instance).fetchOpenOrders('BTC/USDT')) as any[];
    expect(open.map((o) => o.id)).toContain(order.id);
    const canceled: any = await trading(instance).cancelOrder(order.id, 'BTC/USDT');
    expect(canceled.status).toBe('canceled');
    const after = (await trading(instance).fetchOpenOrders('BTC/USDT')) as any[];
    expect(after.map((o) => o.id)).not.toContain(order.id);
    const history = (await trading(instance).fetchOrders('BTC/USDT')) as any[];
    expect(history.find((o) => o.id === order.id)?.status).toBe('canceled');
  });

  it('keeps trigger orders and attached take profit and stop loss in ccxt params; refuses trailing ones', async () => {
    const instance = frozenFactory().create(SPOT);
    const t = trading(instance);
    const ticker: any = await instance.fetchTicker('BTC/USDT');
    const up = Math.round(ticker.ask * 1.05);
    const down = Math.round(ticker.bid * 0.95);
    // triggerPrice with a direction, and ccxt's stopLossPrice alone (a buy stop fires above).
    const stop: any = await t.createOrder('BTC/USDT', 'market', 'buy', 0.01, undefined, { triggerPrice: up, triggerDirection: 'above' });
    expect(stop).toMatchObject({ status: 'open', triggerPrice: up, stopPrice: up, info: { triggerDirection: 'above' } });
    const sl: any = await t.createOrder('BTC/USDT', 'market', 'buy', 0.01, undefined, { stopLossPrice: up + 10 });
    expect(sl.info).toEqual({ triggerDirection: 'above' });
    // Attached to an entry: two legs for what filled.
    const entry: any = await t.createOrder('BTC/USDT', 'market', 'buy', 0.01, undefined, { takeProfit: { triggerPrice: up }, stopLoss: { triggerPrice: down } });
    expect(entry).toMatchObject({ status: 'closed', takeProfitPrice: up, stopLossPrice: down });
    const open = (await t.fetchOpenOrders('BTC/USDT')) as any[];
    expect(open.filter((o) => o.side === 'sell').map((o) => [o.triggerPrice, o.amount])).toEqual([
      [up, 0.01],
      [down, 0.01],
    ]);
    await expect(t.createOrder('BTC/USDT', 'market', 'sell', 0.01, undefined, { trailingPercent: 1 })).rejects.toMatchObject({ name: 'NotSupported' });
    expect((await instance.getCapabilities()).has).toMatchObject({ createTriggerOrder: true, createOrderWithTakeProfitAndStopLoss: true, createTrailingPercentOrder: false });
  });

  it('reports paper errors under ccxt error names', async () => {
    const t = trading(frozenFactory().create(SPOT));
    await expect(t.createOrder('BTC/USDT', 'limit', 'buy', 0.01)).rejects.toMatchObject({ name: 'ArgumentsRequired' });
    await expect(t.createOrder('BTC/USD:BTC', 'market', 'buy', 1)).rejects.toMatchObject({ name: 'BadSymbol' });
    await expect(t.createOrder('BTC/USDT', 'market', 'buy', 0.00001)).rejects.toMatchObject({ name: 'InvalidOrder' });
    await expect(t.createOrder('BTC/USDT', 'market', 'buy', 1_000)).rejects.toMatchObject({ name: 'InsufficientFunds' });
    await expect(t.createOrder('BTC/USDT', 'stop', 'buy', 0.01, 1)).rejects.toMatchObject({ name: 'NotSupported' });
    await expect(t.cancelOrder('no-such-order', 'BTC/USDT')).rejects.toMatchObject({ name: 'OrderNotFound' });
  });

  it('trades derivatives from the futures wallet', async () => {
    const factory = frozenFactory();
    const swap = factory.create(SWAP);
    const balance: any = await swap.fetchBalance();
    expect(Object.keys(balance.total)).toEqual(['USDT']);
    const contractsOf = async () => ((await trading(swap).fetchPositions(['BTC/USDT:USDT'])) as any[])[0]?.contracts ?? 0;
    const before = await contractsOf();
    await trading(swap).createOrder('BTC/USDT:USDT', 'market', 'buy', 0.01);
    expect(await contractsOf()).toBeCloseTo(before + 0.01, 8);
    const position = ((await trading(swap).fetchPositions(['BTC/USDT:USDT'])) as any[])[0];
    expect(position).toMatchObject({ symbol: 'BTC/USDT:USDT', side: 'long', marginMode: 'cross', hedged: false, contractSize: 1, timestamp: T0_MS });
    expect(position.initialMarginPercentage).toBeGreaterThan(0);

    // Without a symbol, lists follow the instance's market type, as on ccxt.
    const swapTrades = (await trading(swap).fetchMyTrades()) as any[];
    expect(swapTrades.length).toBeGreaterThan(0);
    expect(swapTrades.every((trade) => trade.symbol.includes(':'))).toBe(true);
    const spotTrades = (await trading(factory.create(SPOT)).fetchMyTrades()) as any[];
    expect(spotTrades.every((trade) => !trade.symbol.includes(':'))).toBe(true);

    const ledger = (await trading(swap).fetchLedger('usdt')) as any[];
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger.every((entry) => entry.currency === 'USDT' && entry.account === 'future')).toBe(true);
  });

  it('answers setLeverage like the ccxt provider', async () => {
    const t = trading(frozenFactory().create(SWAP));
    const set = await t.setLeverage(10, 'BTC/USDT:USDT');
    expect(set).toEqual({ symbol: 'BTC/USDT:USDT', leverage: 10, success: true, message: 'Set to 10x' });
    expect(await t.setLeverage(10, 'BTC/USDT:USDT')).toEqual({ symbol: 'BTC/USDT:USDT', leverage: 10, success: true, unchanged: true, message: 'Already at 10x' });
    const refused = await t.setLeverage(100_000, 'BTC/USDT:USDT');
    expect(refused).toMatchObject({ success: false, leverage: 100_000 });
    expect(refused.message.length).toBeLessThanOrEqual(160);
    expect(await t.fetchLeverages(['BTC/USDT:USDT'])).toEqual([
      { symbol: 'BTC/USDT:USDT', leverage: 10, longLeverage: 10, shortLeverage: 10, marginMode: 'cross', source: 'fetchLeverages' },
    ]);
  });

  it('refuses the rest of a request once its paper account is dropped', async () => {
    const factory = createDemoProviderFactory({ clock: frozenClock(T0), maxAccounts: 1 });
    const instance = factory.create(SWAP);
    expect(await trading(instance).setLeverage(5, 'BTC/USDT:USDT')).toMatchObject({ success: true });
    // Another account opens; the venue holds one, so it drops the first.
    await factory.create({ exchangeId: 'binance', apiKey: 'bob', marketType: 'swap' }).fetchBalance();
    expect(await trading(instance).setLeverage(7, 'ETH/USDT:USDT')).toMatchObject({
      success: false,
      message: expect.stringContaining('reset'),
    });
    await expect(instance.fetchBalance()).rejects.toMatchObject({ name: 'OperationRejected' });
    // The refused change reached neither account; a new request gets the fresh account.
    const fresh = await trading(factory.create(SWAP)).fetchLeverages(['ETH/USDT:USDT']);
    expect(fresh[0]?.leverage).not.toBe(7);
  });

  it('lists leverage markets by type', async () => {
    const t = trading(frozenFactory().create(SWAP));
    const all = await t.leverageMarkets();
    expect(all.length).toBeGreaterThan(0);
    expect(all.map((m) => m.symbol)).toEqual(all.map((m) => m.symbol).sort());
    expect(all.every((m) => m.minLeverage === 1 && (m.maxLeverage ?? 0) > 1)).toBe(true);
    const futures = await t.leverageMarkets('future');
    expect(futures.length).toBeGreaterThan(0);
    expect(futures.every((m) => m.marketType === 'future')).toBe(true);
  });
});

describe('demo transfers', () => {
  it('moves funds between the paper wallets', async () => {
    const instance = frozenFactory().create(SPOT);
    const t = trading(instance);
    expect(await instance.transferAccounts?.()).toEqual({
      supported: true,
      accounts: [{ id: 'spot', label: 'Spot' }, { id: 'funding', label: 'Funding' }, { id: 'future', label: 'USDⓈ-M Futures' }],
    });
    const spotBefore = (await t.fetchTransferBalances!('spot')).USDT ?? 0;
    const fundingBefore = (await t.fetchTransferBalances!('funding')).USDT ?? 0;
    const result = await t.transfer!({ code: ' usdt ', amount: 10, fromAccount: 'spot', toAccount: 'funding' });
    expect(result).toMatchObject({ status: 'ok', code: 'USDT', amount: 10, fromAccount: 'spot', toAccount: 'funding', timestampUs: T0 });
    expect(result.id).toEqual(expect.any(String));
    expect((await t.fetchTransferBalances!('spot')).USDT).toBeCloseTo(spotBefore - 10, 8);
    expect((await t.fetchTransferBalances!('funding')).USDT).toBeCloseTo(fundingBefore + 10, 8);
  });

  it('refuses transfers the route would refuse', async () => {
    const t = trading(frozenFactory().create(SPOT));
    await expect(t.fetchTransferBalances!('margin')).rejects.toMatchObject({ name: 'BadRequest', message: 'Unknown account: margin' });
    await expect(t.transfer!({ code: 'USDT', amount: 1, fromAccount: 'spot', toAccount: 'spot' })).rejects.toMatchObject({ message: 'Source and target accounts must differ' });
    await expect(t.transfer!({ code: 'USDT', amount: 0, fromAccount: 'spot', toAccount: 'future' })).rejects.toMatchObject({ message: 'Amount must be greater than zero' });
    await expect(t.transfer!({ code: 'USDT', amount: 1, fromAccount: 'spot', toAccount: 'margin' })).rejects.toMatchObject({ message: 'Unknown account: margin' });
    await expect(t.transfer!({ code: 'USDT', amount: 1e12, fromAccount: 'spot', toAccount: 'future' })).rejects.toMatchObject({ name: 'InsufficientFunds' });
  });
});

describe('demo streams', () => {
  it('answers the first call at once, then paces each stream', async () => {
    const { pauses, sleep } = recordingSleep();
    const instance = frozenFactory(undefined, sleep).create(SPOT);
    expect(instance.supportsWatch('ticker')).toBe(true);
    expect(instance.supportsWatch('balance')).toBe(true);

    const first: any = await instance.watch('ticker', 'BTC/USDT');
    expect(pauses).toEqual([]);
    expect(await instance.watch('ticker', 'BTC/USDT')).toEqual(first);
    expect(pauses).toEqual([WATCH_INTERVAL_MS.ticker]);

    const book: any = await instance.watch('orderbook', 'BTC/USDT');
    expect(book.bids).toHaveLength(STREAM_BOOK_DEPTH);
    await instance.watch('orderbook', 'BTC/USDT');
    const candles: any = await instance.watch('ohlcv', 'BTC/USDT', '5m');
    expect(candles).toHaveLength(1);
    expect(candles[0][0] % 300_000).toBe(0);
    await instance.watch('ohlcv', 'BTC/USDT', '5m');
    // Each symbol and timeframe is its own stream.
    await instance.watch('ohlcv', 'BTC/USDT', '1h');
    await instance.watch('ticker', 'ETH/USDT');
    expect(pauses).toEqual([WATCH_INTERVAL_MS.ticker, WATCH_INTERVAL_MS.orderbook, WATCH_INTERVAL_MS.ohlcv]);
  });

  it('streams each trade once, the backlog first', async () => {
    const { clock, advance } = manualClock();
    const { pauses, sleep } = recordingSleep((ms) => advance(ms * US_PER_MS));
    const instance = createDemoProviderFactory({ clock, sleep }).create(SPOT);
    const backlog = (await instance.watch('trades', 'BTC/USDT')) as any[];
    expect(backlog).toHaveLength(STREAM_FIRST_TRADES);
    expect(backlog.at(-1).timestamp).toBeLessThanOrEqual(T0_MS);

    const seen = new Set(backlog.map((trade) => trade.id));
    let last = backlog.at(-1).timestamp as number;
    for (let round = 0; round < 5; round++) {
      const fresh = (await instance.watch('trades', 'BTC/USDT')) as any[];
      expect(fresh.length).toBeGreaterThan(0);
      for (const trade of fresh) {
        expect(seen.has(trade.id)).toBe(false);
        expect(trade.timestamp).toBeGreaterThanOrEqual(last);
        seen.add(trade.id);
      }
      last = fresh.at(-1).timestamp;
    }
    expect(pauses.every((ms) => ms === WATCH_INTERVAL_MS.trades)).toBe(true);
  });

  it('sends a balance again only after it changes', async () => {
    let onPause: (() => Promise<void>) | undefined;
    const { pauses, sleep } = recordingSleep(() => onPause?.());
    const factory = frozenFactory(undefined, sleep);
    const instance = factory.create(SPOT);
    const first: any = await instance.watch('balance', 'BTC/USDT');
    let quietPauses = 0;
    onPause = async () => {
      quietPauses += 1;
      // The second quiet check finds a fill made through another instance of the account.
      if (quietPauses === 2) await trading(factory.create(SPOT)).createOrder('BTC/USDT', 'market', 'buy', 0.01);
    };
    const second: any = await instance.watch('balance', 'BTC/USDT');
    expect(pauses).toEqual([WATCH_INTERVAL_MS.balance, WATCH_INTERVAL_MS.balance]);
    expect(second.BTC.total).toBeCloseTo(first.BTC.total + 0.01, 8);
    expect(second.free.BTC).toBe(second.BTC.free);
  });

  it('ends streams it cannot serve instead of retrying them', async () => {
    const instance = frozenFactory().create(SPOT);
    await expect(instance.watch('ohlcv', 'BTC/USDT')).rejects.toThrow('Timeframe is required for OHLCV subscription');
    await expect(instance.watch('ohlcv', 'BTC/USDT', '7m')).rejects.toMatchObject({ name: 'NotSupported' });
    await expect(instance.watch('orders' as never, 'BTC/USDT')).rejects.toMatchObject({ name: 'NotSupported' });
    expect(instance.supportsWatch('positions' as never)).toBe(false);
  });

  it('stops a waiting stream on dispose and refuses new ones', async () => {
    const instance = frozenFactory().create(SPOT);
    await instance.watch('ticker', 'BTC/USDT');
    const waiting = instance.watch('ticker', 'BTC/USDT');
    await instance.dispose?.();
    await expect(waiting).rejects.toThrow('Provider instance disposed');
    await expect(instance.watch('orderbook', 'BTC/USDT')).rejects.toThrow('Provider instance disposed');
  });
});

describe('abortableSleep', () => {
  it('waits, and rejects at once on an aborted signal', async () => {
    const controller = new AbortController();
    await expect(abortableSleep(1, controller.signal)).resolves.toBeUndefined();
    const pending = abortableSleep(60_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('Provider instance disposed');
    await expect(abortableSleep(1, controller.signal)).rejects.toThrow('Provider instance disposed');
  });
});

describe('demo leverage writes', () => {
  it('ask the server for no pause between them (#201)', () => {
    expect(trading(frozenFactory().create(SWAP)).leverageWriteDelayMs).toBe(0);
  });
});
