import { providerRegistry } from '../providers/registry';
import { fromServerFactory } from './adapter';
import type { MarketProvider } from './provider';

const adapted = new WeakMap<AbortSignal, MarketProvider>();

/**
 * The registered providers, built-in ones and those of modules, as market
 * providers, adapted once per registration. `allExchanges` lists the exchanges
 * of a provider that serves all.
 */
export function registeredProviders(allExchanges: () => string[]): MarketProvider[] {
  return providerRegistry.entries().map(({ factory, moduleId, removed }) => {
    let provider = adapted.get(removed);
    if (!provider) {
      provider = fromServerFactory(factory, {
        kind: moduleId ? 'module' : 'builtin',
        ...(moduleId ? { moduleId } : {}),
        allExchanges,
        removed,
      });
      adapted.set(removed, provider);
    }
    return provider;
  });
}
