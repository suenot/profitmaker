import { providerRegistry, type Registration } from '../providers/registry';
import { fromServerFactory } from './adapter';
import type { MarketProvider } from './provider';

const adapted = new WeakMap<Registration, MarketProvider>();

/**
 * The registered providers, built-in ones and those of modules, as market
 * providers. `allExchanges` lists the exchanges of a provider that serves all.
 */
export function registeredProviders(allExchanges: () => string[]): MarketProvider[] {
  return providerRegistry.entries().map((registration) => {
    let provider = adapted.get(registration);
    if (!provider) {
      const { factory, moduleId, removed } = registration;
      provider = fromServerFactory(factory, {
        kind: moduleId ? 'module' : 'builtin',
        ...(moduleId ? { moduleId } : {}),
        allExchanges,
        removed,
      });
      adapted.set(registration, provider);
    }
    return provider;
  });
}
