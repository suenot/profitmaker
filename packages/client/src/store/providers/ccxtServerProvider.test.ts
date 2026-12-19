import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createCCXTServerProvider, deriveSocketUrl } from './ccxtServerProvider';
import type { CCXTServerProvider } from '../../types/dataProviders';
import type { CCXTInstanceConfig } from './ccxtServerProvider';
import { forgetServerModes, learnServerMode } from '../../services/serverMode';

// Socket.IO mock with a real listener registry (so `off` actually detaches) that
// acks `subscribe` with a server-assigned id of the form
// `${socket.id}:${subscriptionKey}` — exactly what the terminal server sends.
const socketEmits: Array<{ event: string; payload: any }> = [];
const socketListeners = new Map<string, Set<(d?: any) => void>>();

const fireSocketEvent = (event: string, payload?: any) => {
  for (const cb of [...(socketListeners.get(event) ?? [])]) cb(payload);
};

/** Subscribes the mock server refuses, by symbol. */
const refusedSymbols = new Set<string>();
/** When true the mock server does not ack subscribes. */
let holdAcks = false;
let ioCalls = 0;

const fakeSocket = {
  id: 'sock-1',
  connected: false,
  on(event: string, cb: (d?: any) => void) {
    if (!socketListeners.has(event)) socketListeners.set(event, new Set());
    socketListeners.get(event)!.add(cb);
    return this;
  },
  off(event: string, cb: (d?: any) => void) {
    socketListeners.get(event)?.delete(cb);
    return this;
  },
  emit(event: string, payload?: any) {
    socketEmits.push({ event, payload });
    if (event === 'subscribe' && !holdAcks) {
      const { exchangeId, symbol, dataType, timeframe } = payload;
      // Defer, like a real round trip.
      queueMicrotask(() => {
        if (refusedSymbols.has(symbol)) {
          fireSocketEvent('subscription_error', { error: 'refused', exchangeId, symbol, dataType, timeframe });
          return;
        }
        const key = [exchangeId, symbol, dataType, ...(timeframe ? [timeframe] : [])].join(':');
        fireSocketEvent('subscribed', {
          exchangeId,
          symbol,
          dataType,
          timeframe,
          subscriptionId: `${fakeSocket.id}:${key}`,
        });
      });
    }
    return this;
  },
  disconnect() {},
};

vi.mock('socket.io-client', () => ({
  io: () => {
    ioCalls++;
    queueMicrotask(() => {
      fakeSocket.connected = true;
      fireSocketEvent('connect');
    });
    return fakeSocket;
  },
}));

// The provider reads its server's mode before any request or stream (#201):
// every test here talks to a live server whose mode the page has read.
beforeEach(async () => {
  await learnServerMode('http://localhost:3001', async () => new Response(JSON.stringify({ status: 'ok', demo: false })));
});
afterEach(() => forgetServerModes());

describe('deriveSocketUrl', () => {
  test('uses the next port for explicit local server URLs', () => {
    expect(deriveSocketUrl('http://localhost:3001')).toBe('http://localhost:3002');
    expect(deriveSocketUrl('http://127.0.0.1:4000/')).toBe('http://127.0.0.1:4001');
  });

  test('keeps reverse-proxied URLs without explicit ports unchanged', () => {
    expect(deriveSocketUrl('https://api.profitmaker.cc')).toBe('https://api.profitmaker.cc');
  });

  test('falls back to trimming invalid URLs', () => {
    expect(deriveSocketUrl('not-a-url/')).toBe('not-a-url');
  });
});

const makeServerProvider = (): CCXTServerProvider => ({
  id: 'test-server',
  type: 'ccxt-server',
  name: 'Test Server',
  status: 'connected',
  exchanges: ['*'],
  priority: 1,
  config: { serverUrl: 'http://localhost:3001' },
});

const resetSocket = () => {
  socketEmits.length = 0;
  socketListeners.clear();
  refusedSymbols.clear();
  holdAcks = false;
  ioCalls = 0;
  fakeSocket.connected = false;
  fakeSocket.id = 'sock-1';
};

const CONFIG = { exchangeId: 'binance', marketType: 'spot', ccxtType: 'pro' } as CCXTInstanceConfig;

// #68/#94: the one-shot REST `watch*` long-poll is gone. A watch without a
// callback must fail loudly instead of quietly hitting a removed route.
describe('createExchangeProxy watch* methods need a callback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('watchOrderBook without onData rejects and sends no request', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const provider = createCCXTServerProvider(makeServerProvider());
    const instance = await provider.getWebSocketInstance('binance', 'spot');
    fetchMock.mockClear();

    await expect(instance.watchOrderBook('BTC/USDT')).rejects.toThrow(/onData/);
    await expect(instance.watchOHLCV('BTC/USDT', '1m')).rejects.toThrow(/onData/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the server mode comes before any stream (#201)', () => {
  beforeEach(() => {
    resetSocket();
    forgetServerModes();
  });
  afterEach(() => vi.unstubAllGlobals());

  test('opens no socket before the page has read the server mode', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unavailable', { status: 503 })) as unknown as typeof fetch);
    const provider = createCCXTServerProvider(makeServerProvider());

    await expect(provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {})).rejects.toThrow(/mode/);
    expect(ioCalls).toBe(0);
  });
});

describe('socket streams (#68)', () => {
  beforeEach(resetSocket);

  test('subscriptions of one provider share one socket', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    await provider.subscribeWebSocket('binance', 'BTC/USDT', 'orderbook', CONFIG, () => {}, () => {});
    await provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {});
    await provider.subscribeWebSocket('binance', 'ETH/USDT', 'ohlcv', CONFIG, () => {}, () => {}, '1m');

    expect(ioCalls).toBe(1);
  });

  test('a reconnect replays every subscription and routes data by the new id', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    const received: unknown[] = [];
    const firstId = await provider.subscribeWebSocket('binance', 'BTC/USDT', 'ohlcv', CONFIG, (d) => received.push(d), () => {}, '1m');
    expect(firstId).toBe('sock-1:binance:BTC/USDT:ohlcv:1m');

    // socket.io reconnects on its own with a new socket id.
    fakeSocket.id = 'sock-2';
    socketEmits.length = 0;
    fireSocketEvent('connect');
    await Promise.resolve();

    expect(socketEmits).toEqual([
      { event: 'subscribe', payload: { exchangeId: 'binance', symbol: 'BTC/USDT', dataType: 'ohlcv', timeframe: '1m', config: CONFIG } },
    ]);
    fireSocketEvent('data', { subscriptionId: 'sock-2:binance:BTC/USDT:ohlcv:1m', data: [[1, 2, 3, 4, 5, 6]] });
    expect(received).toHaveLength(1);

    // The caller still holds the first id; it must reach the new server id.
    await provider.unsubscribeWebSocket(firstId);
    expect(socketEmits.at(-1)).toEqual({ event: 'unsubscribe', payload: { subscriptionId: 'sock-2:binance:BTC/USDT:ohlcv:1m' } });
  });

  test('the timeframe tells two candle streams apart', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    const one: unknown[] = [];
    const five: unknown[] = [];
    await provider.subscribeWebSocket('binance', 'BTC/USDT', 'ohlcv', CONFIG, (d) => one.push(d), () => {}, '1m');
    await provider.subscribeWebSocket('binance', 'BTC/USDT', 'ohlcv', CONFIG, (d) => five.push(d), () => {}, '5m');

    fireSocketEvent('data', { subscriptionId: 'sock-1:binance:BTC/USDT:ohlcv:5m', data: [] });
    expect(one).toHaveLength(0);
    expect(five).toHaveLength(1);
  });

  test('a refusal naming its stream rejects only that subscribe', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    refusedSymbols.add('BAD/USDT');
    const bad = provider.subscribeWebSocket('binance', 'BAD/USDT', 'trades', CONFIG, () => {}, () => {});
    const good = provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {});

    await expect(bad).rejects.toThrow('refused');
    await expect(good).resolves.toBe('sock-1:binance:BTC/USDT:trades');
  });

  test('an anonymous refusal from an older server rejects the pending subscribes', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    holdAcks = true;
    const pending = provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {});
    await vi.waitFor(() => expect(socketEmits.some((e) => e.event === 'subscribe')).toBe(true));

    fireSocketEvent('subscription_error', { error: 'Subscription limit reached' });
    await expect(pending).rejects.toThrow('Subscription limit reached');
  });

  test('a fatal stream error drops the stream, so a reconnect does not replay it', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    const errors: unknown[] = [];
    await provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, (e) => errors.push(e));

    fireSocketEvent('error', { subscriptionId: 'sock-1:binance:BTC/USDT:trades', error: 'bad symbol', fatal: true });
    expect(errors).toEqual([{ subscriptionId: 'sock-1:binance:BTC/USDT:trades', error: 'bad symbol', fatal: true }]);

    socketEmits.length = 0;
    fireSocketEvent('connect');
    expect(socketEmits).toEqual([]);
    // And the same stream can be subscribed again.
    await expect(
      provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {}),
    ).resolves.toBe('sock-1:binance:BTC/USDT:trades');
  });

  test('a duplicate subscribe is refused locally', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    await provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {});
    await expect(
      provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {}),
    ).rejects.toThrow(/Already subscribed/);
  });

  test('unsubscribing before the ack rejects the subscribe and tells the server', async () => {
    const provider = createCCXTServerProvider(makeServerProvider());
    holdAcks = true;
    const pending = provider.subscribeWebSocket('binance', 'BTC/USDT', 'trades', CONFIG, () => {}, () => {});
    await vi.waitFor(() => expect(socketEmits.some((e) => e.event === 'subscribe')).toBe(true));

    await provider.unsubscribeWebSocket('binance:BTC/USDT:trades');
    await expect(pending).rejects.toThrow(/before the server acknowledged/);
    expect(socketEmits.at(-1)).toEqual({ event: 'unsubscribe', payload: { subscriptionId: 'sock-1:binance:BTC/USDT:trades' } });
  });
});

// Regression test for the subscription leak: the server keys its
// activeSubscriptions by the id IT assigns (`${socket.id}:${subscriptionKey}`).
// The client used to discard that id and emit `unsubscribe` with its own local
// `exchange:symbol:dataType` key, so the server's lookup missed,
// stopWebSocketSubscription no-opped, and the watch loop ran forever — leaking a
// live upstream exchange stream on every symbol change or widget close.
describe('unsubscribe sends the server-assigned subscription id', () => {
  const makeProvider = (): CCXTServerProvider => ({
    id: 'test-server',
    type: 'ccxt-server',
    name: 'Test Server',
    status: 'connected',
    exchanges: ['*'],
    priority: 1,
    config: { serverUrl: 'http://localhost:3001' },
  });

  const LOCAL_KEY = 'binance:BTC/USDT:orderbook';
  const SERVER_ID = `sock-1:${LOCAL_KEY}`;

  const subscribe = async () => {
    const provider = createCCXTServerProvider(makeProvider());
    const id = await provider.subscribeWebSocket(
      'binance',
      'BTC/USDT',
      'orderbook',
      { exchangeId: 'binance', marketType: 'spot', ccxtType: 'pro' } as any,
      () => {},
      () => {},
    );
    return { provider, id };
  };

  const lastUnsubscribe = () => socketEmits.filter((e) => e.event === 'unsubscribe').at(-1);

  beforeEach(resetSocket);

  test('subscribeWebSocket resolves with the server id, not the local key', async () => {
    const { id } = await subscribe();

    expect(id).toBe(SERVER_ID);
    expect(id).not.toBe(LOCAL_KEY);
  });

  test('unsubscribing by server id emits that id', async () => {
    const { provider, id } = await subscribe();

    await provider.unsubscribeWebSocket(id);

    expect(lastUnsubscribe()?.payload).toEqual({ subscriptionId: SERVER_ID });
  });

  test('unsubscribing by local key still resolves to the server id', async () => {
    const { provider } = await subscribe();

    // The reverse lookup direction must not silently no-op.
    await provider.unsubscribeWebSocket(LOCAL_KEY);

    expect(lastUnsubscribe()?.payload).toEqual({ subscriptionId: SERVER_ID });
  });

  test('unsubscribe detaches the data handler so it stops firing', async () => {
    const provider = createCCXTServerProvider(makeProvider());
    const received: unknown[] = [];
    const id = await provider.subscribeWebSocket(
      'binance',
      'BTC/USDT',
      'orderbook',
      { exchangeId: 'binance', marketType: 'spot', ccxtType: 'pro' } as any,
      (d) => received.push(d),
      () => {},
    );

    fireSocketEvent('data', { subscriptionId: SERVER_ID, bids: [] });
    expect(received).toHaveLength(1);

    await provider.unsubscribeWebSocket(id);
    fireSocketEvent('data', { subscriptionId: SERVER_ID, bids: [] });

    expect(received).toHaveLength(1);
  });
});
