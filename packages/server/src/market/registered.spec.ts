import { afterEach, describe, expect, it } from 'vitest';
import type { ServerProviderFactory, ServerProviderInstance } from '@profitmaker/types';
import { providerRegistry } from '../providers/registry';
import { registeredProviders } from './registered';

const MODULE = 'prices';

const factory = (id = 'prices'): ServerProviderFactory => ({
  id,
  displayName: 'Prices',
  supportedExchanges: ['pricesx'],
  priority: 150,
  create: () => ({ supportsWatch: () => true }) as unknown as ServerProviderInstance,
});
const provider = () => registeredProviders(() => []).find((p) => p.moduleId === MODULE)!;

afterEach(() => {
  providerRegistry.onChange = undefined;
  providerRegistry.unregisterModule(MODULE);
});

describe('registered providers', () => {
  it('keep one market provider from registration to removal', () => {
    const same = factory();
    providerRegistry.register(same, MODULE);
    const first = provider();
    expect(first).toMatchObject({ id: 'prices', kind: 'module', moduleId: MODULE });
    expect(provider()).toBe(first);

    providerRegistry.unregister(same.id, MODULE);
    expect(first.removed?.aborted).toBe(true);
    providerRegistry.register(same, MODULE);
    expect(provider()).not.toBe(first);
    expect(provider().removed?.aborted).toBe(false);
  });

  it('tell every registration and removal', () => {
    const seen: string[][] = [];
    providerRegistry.onChange = () => seen.push(registeredProviders(() => []).filter((p) => p.moduleId === MODULE).map((p) => p.id));
    providerRegistry.register(factory('a'), MODULE);
    providerRegistry.register(factory('b'), MODULE);
    expect(providerRegistry.unregisterModule(MODULE)).toEqual(['a', 'b']);
    expect(seen).toEqual([['a'], ['a', 'b'], ['b'], []]);
  });

  it('never take an id of the server', () => {
    for (const id of ['ccxt', 'ccxt-accounts', 'demo', 'tradersdk']) {
      expect(() => providerRegistry.register(factory(id), MODULE)).toThrow('belongs to the server');
    }
  });
});
