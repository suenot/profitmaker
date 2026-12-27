import ccxt from 'ccxt';
import { providerRegistry } from '../providers/registry';
import { fromServerFactory } from './adapter';
import type { MarketProvider } from './provider';
import { MarketRegistry } from './registry';

export { MarketRegistry } from './registry';
export { StreamHub } from './hub';
export { ContractError, toContractError } from './errors';
export { loadRemoteProviders } from './remote';
export type { MarketProvider } from './provider';

const adapted = new WeakMap<AbortSignal, MarketProvider>();
let remoteProviders: MarketProvider[] = [];

const allExchanges = (): string[] => (ccxt as unknown as { exchanges: string[] }).exchanges;

/** The factories of built-in and module providers as market providers, adapted once per registration. */
function adaptedFactories(): MarketProvider[] {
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

/** Install the remote providers (from loadRemoteProviders). Ids must not clash with built-in or module ids. */
export function setRemoteProviders(providers: MarketProvider[]): void {
  for (const provider of providers) {
    if (providerRegistry.has(provider.id)) throw new Error(`remote provider id '${provider.id}' is taken by a registered provider`);
  }
  remoteProviders = [...providers];
}

/** Every provider of the process: built-in, module and remote ones. */
export const marketRegistry = new MarketRegistry(() => [
  ...adaptedFactories(),
  ...remoteProviders.filter((p) => !providerRegistry.has(p.id)),
]);
