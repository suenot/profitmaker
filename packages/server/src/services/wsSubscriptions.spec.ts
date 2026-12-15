import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Stopping a stream disposes its provider instance (#70), also when the stop
 * lands while the provider is still resolving.
 */

const mocks = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock('../providers', () => ({ providerRegistry: { resolve: mocks.resolve } }));

const {
  addSubscription,
  startWebSocketSubscription,
  removeSubscriptionFromSocket,
  removeSocketSubscriptions,
} = await import('./wsSubscriptions');

const never = () => new Promise<never>(() => {});

function fakeInstance() {
  return { watch: vi.fn(never), dispose: vi.fn(async () => {}) };
}

let seq = 0;
function makeSubscription() {
  seq += 1;
  return {
    id: `sub-${seq}`,
    socketId: `socket-${seq}`,
    exchangeId: 'binance',
    symbol: 'BTC/USDT',
    dataType: 'trades' as const,
    config: { exchangeId: 'binance', ccxtType: 'pro' as const },
    isActive: true,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => vi.clearAllMocks());

describe('websocket subscription stop', () => {
  it('disposes the provider instance on unsubscribe', async () => {
    const instance = fakeInstance();
    mocks.resolve.mockResolvedValue({ instance, providerId: 'ccxt' });
    const sub = makeSubscription();
    addSubscription(sub);
    await startWebSocketSubscription(sub, vi.fn(), vi.fn());
    expect(instance.watch).toHaveBeenCalledTimes(1);

    removeSubscriptionFromSocket(sub.socketId, sub.id);
    await flush();
    expect(instance.dispose).toHaveBeenCalledTimes(1);
  });

  it('disposes on socket disconnect', async () => {
    const instance = fakeInstance();
    mocks.resolve.mockResolvedValue({ instance, providerId: 'ccxt' });
    const sub = makeSubscription();
    addSubscription(sub);
    await startWebSocketSubscription(sub, vi.fn(), vi.fn());

    removeSocketSubscriptions(sub.socketId);
    await flush();
    expect(instance.dispose).toHaveBeenCalledTimes(1);
  });

  it('disposes an instance that resolves after the stop and never watches it', async () => {
    const instance = fakeInstance();
    let resolve!: (v: any) => void;
    mocks.resolve.mockReturnValue(new Promise((r) => { resolve = r; }));
    const sub = makeSubscription();
    addSubscription(sub);
    const starting = startWebSocketSubscription(sub, vi.fn(), vi.fn());

    removeSubscriptionFromSocket(sub.socketId, sub.id);
    resolve({ instance, providerId: 'ccxt' });
    await starting;
    await flush();
    expect(instance.watch).not.toHaveBeenCalled();
    expect(instance.dispose).toHaveBeenCalledTimes(1);
  });
});
