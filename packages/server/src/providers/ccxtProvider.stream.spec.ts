import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Stream lifecycle of the ccxt provider (#70): watch() leases the shared
 * instance, and dispose() releases the lease and unwatches each channel whose
 * last consumer left. ccxtCache is mocked, so nothing touches the network.
 */

const mocks = vi.hoisted(() => ({
  current: null as any,
  getCCXTInstance: vi.fn(),
  releaseCCXTInstance: vi.fn(),
}));

vi.mock('../services/ccxtCache', () => ({
  getCCXTInstance: mocks.getCCXTInstance,
  releaseCCXTInstance: mocks.releaseCCXTInstance,
}));

const { ccxtProviderFactory } = await import('./ccxtProvider');

const config = { exchangeId: 'binance', ccxtType: 'pro' } as any;

function fakeExchange(has: Record<string, boolean> = {}) {
  return {
    id: 'fake',
    has: {
      watchTrades: true,
      unWatchTrades: true,
      watchOHLCV: true,
      unWatchOHLCV: true,
      watchTicker: true,
      ...has,
    },
    watchTrades: vi.fn(async () => []),
    unWatchTrades: vi.fn(async () => true),
    watchOHLCV: vi.fn(async () => []),
    unWatchOHLCV: vi.fn(async () => true),
    watchTicker: vi.fn(async () => ({})),
  };
}

const consumer = () => ccxtProviderFactory.create(config) as any;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.current = fakeExchange();
  mocks.getCCXTInstance.mockImplementation(async () => mocks.current);
  mocks.releaseCCXTInstance.mockResolvedValue(undefined);
});

describe('ccxt provider stream lifecycle', () => {
  it('leases the instance for watching and releases it without closing', async () => {
    const a = consumer();
    await a.watch('trades', 'BTC/USDT');
    await a.watch('trades', 'BTC/USDT');
    expect(mocks.getCCXTInstance).toHaveBeenCalledWith(config, { lease: true });
    expect(mocks.getCCXTInstance.mock.calls.filter(([, o]) => o?.lease)).toHaveLength(1);

    await a.dispose();
    expect(mocks.releaseCCXTInstance).toHaveBeenCalledTimes(1);
    expect(mocks.releaseCCXTInstance).toHaveBeenCalledWith(config, mocks.current, { close: false });
    expect(mocks.current.unWatchTrades).toHaveBeenCalledWith('BTC/USDT');
  });

  it('keeps a shared channel open until its last consumer leaves', async () => {
    const a = consumer();
    const b = consumer();
    await a.watch('trades', 'BTC/USDT');
    await b.watch('trades', 'BTC/USDT');

    await a.dispose();
    expect(mocks.current.unWatchTrades).not.toHaveBeenCalled();

    await b.dispose();
    expect(mocks.current.unWatchTrades).toHaveBeenCalledTimes(1);
  });

  it('passes the timeframe to unWatchOHLCV and counts timeframes apart', async () => {
    const a = consumer();
    const b = consumer();
    await a.watch('ohlcv', 'BTC/USDT', '1m');
    await b.watch('ohlcv', 'BTC/USDT', '5m');

    await a.dispose();
    expect(mocks.current.unWatchOHLCV).toHaveBeenCalledTimes(1);
    expect(mocks.current.unWatchOHLCV).toHaveBeenCalledWith('BTC/USDT', '1m');
  });

  it('releases the lease on an exchange without unWatch support', async () => {
    const a = consumer();
    await a.watch('ticker', 'BTC/USDT');
    await expect(a.dispose()).resolves.toBeUndefined();
    expect(mocks.releaseCCXTInstance).toHaveBeenCalledTimes(1);
  });

  it('takes no lease and releases nothing for a consumer that never watched', async () => {
    await consumer().dispose();
    expect(mocks.getCCXTInstance.mock.calls.filter(([, o]) => o?.lease)).toHaveLength(0);
    expect(mocks.releaseCCXTInstance).not.toHaveBeenCalled();
  });

  it('refuses to watch after dispose, also when dispose lands during the lease await', async () => {
    let resolveLease!: (ex: any) => void;
    mocks.getCCXTInstance.mockImplementation(async (_c: any, o: any) =>
      o?.lease ? new Promise((r) => { resolveLease = r; }) : mocks.current);
    const a = consumer();
    const pending = a.watch('trades', 'BTC/USDT');
    const disposing = a.dispose();
    resolveLease(mocks.current);
    await expect(pending).rejects.toThrow('disposed');
    await disposing;
    expect(mocks.current.watchTrades).not.toHaveBeenCalled();
    expect(mocks.current.unWatchTrades).not.toHaveBeenCalled();
    await expect(a.watch('trades', 'BTC/USDT')).rejects.toThrow('disposed');
  });

  it('ends although the exchange never confirms that the channel is stopped', async () => {
    vi.useFakeTimers();
    try {
      mocks.current.unWatchTrades = vi.fn(() => new Promise(() => {}));
      const a = consumer();
      await a.watch('trades', 'BTC/USDT');
      const disposing = a.dispose();
      await vi.advanceTimersByTimeAsync(3_000);
      await disposing;
      expect(mocks.current.unWatchTrades).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries the lease after a failed creation', async () => {
    let failed = false;
    mocks.getCCXTInstance.mockImplementation(async (_c: any, o: any) => {
      if (o?.lease && !failed) { failed = true; throw new Error('boom'); }
      return mocks.current;
    });
    const a = consumer();
    await expect(a.watch('trades', 'BTC/USDT')).rejects.toThrow('boom');
    await a.watch('trades', 'BTC/USDT');
    expect(mocks.current.watchTrades).toHaveBeenCalledTimes(1);
  });
});
