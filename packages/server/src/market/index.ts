import ccxt from 'ccxt';
import { providerRegistry } from '../providers/registry';
import type { MarketProvider } from './provider';
import { registeredProviders } from './registered';
import { MarketRegistry } from './registry';

export { MarketRegistry } from './registry';
export { StreamHub } from './hub';
export { ContractError, toContractError } from './errors';
export { loadRemoteProviders } from './remote';
export type { MarketProvider } from './provider';

let remoteProviders: MarketProvider[] = [];

const allExchanges = (): string[] => (ccxt as unknown as { exchanges: string[] }).exchanges;

/** Install the remote providers (from loadRemoteProviders). Ids must not clash with built-in or module ids. */
export function setRemoteProviders(providers: MarketProvider[]): void {
  for (const provider of providers) {
    if (providerRegistry.has(provider.id)) throw new Error(`remote provider id '${provider.id}' is taken by a registered provider`);
  }
  remoteProviders = [...providers];
}

/** Every provider of the process: built-in, module and remote ones. */
export const marketRegistry = new MarketRegistry(() => [
  ...registeredProviders(allExchanges),
  ...remoteProviders.filter((p) => !providerRegistry.has(p.id)),
]);
