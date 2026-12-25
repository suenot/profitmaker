import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerProviderFactory, ServerProviderInstance } from '@profitmaker/types';
import { providerRegistry } from '../providers/registry';
import { registeredProviders } from './registered';

const MODULE = 'prices';
const PAIR = { exchange: 'pricesx', market: 'spot', symbol: 'BTC/USDT' } as const;

const factory = (over: Partial<ServerProviderInstance> = {}, id = 'prices'): ServerProviderFactory => ({
  id,
  displayName: 'Prices',
  supportedExchanges: ['pricesx'],
  priority: 150,
  create: () => ({
    fetchTicker: async (symbol: string) => ({ symbol, last: 7 }),
    supportsWatch: () => true,
    watch: () => new Promise(() => {}),
    ...over,
  }) as unknown as ServerProviderInstance,
});
const provider = () => registeredProviders(() => []).find((p) => p.moduleId === MODULE)!;

afterEach(() => { providerRegistry.unregisterModule(MODULE); });

describe('registered providers', () => {
  it('keep one market provider from registration to removal', () => {
    providerRegistry.register(factory(), MODULE);
    const first = provider();
    expect(first).toMatchObject({ id: 'prices', kind: 'module', moduleId: MODULE });
    expect(provider()).toBe(first);
  });

  it('end a stream that waits for an update when the module goes away', async () => {
    const dispose = vi.fn(async () => {});
    providerRegistry.register(factory({ dispose }), MODULE);
    const stream = provider().stream!({ ...PAIR, type: 'ticker' }, new AbortController().signal)[Symbol.asyncIterator]();
    const next = stream.next();
    providerRegistry.unregisterModule(MODULE);
    await expect(next).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE', message: 'provider prices was removed' } });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('answer nothing after the removal, also when the same factory is registered again', async () => {
    const same = factory();
    providerRegistry.register(same, MODULE);
    const old = provider();
    providerRegistry.unregister(same.id, MODULE);
    providerRegistry.register(same, MODULE);
    await expect(old.ticker(PAIR)).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE' } });
    await expect(provider().ticker(PAIR)).resolves.toMatchObject({ last: 7 });
  });

  it('never take an id of the server', () => {
    for (const id of ['ccxt', 'ccxt-accounts', 'demo', 'tradersdk']) {
      expect(() => providerRegistry.register(factory({}, id), MODULE)).toThrow('belongs to the server');
    }
  });
});
