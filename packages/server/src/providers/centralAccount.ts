import type { ProviderRequestConfig } from '@profitmaker/types';

/**
 * Marks a provider config as resolved from a central account (`accountId`).
 *
 * The mark is a module-private symbol: it survives object spread, a JSON request body
 * cannot set it, and the provider contract stays as it is. Providers that keep their own
 * accounts (the demo's paper accounts) name the account by this id rather than by the keys,
 * so the read and trade keys of one central account reach one account.
 */
const CENTRAL_ACCOUNT = Symbol('profitmaker.centralAccount');

type Marked = ProviderRequestConfig & { [CENTRAL_ACCOUNT]?: string };

/** A copy of `config` marked as resolved from the central account `accountId`. */
export function withCentralAccount(config: ProviderRequestConfig, accountId: string): ProviderRequestConfig {
  const marked: Marked = { ...config, [CENTRAL_ACCOUNT]: accountId };
  return marked;
}

/** The central account id the config was resolved from, if any. */
export function centralAccountOf(config: ProviderRequestConfig): string | undefined {
  const id = (config as Marked)[CENTRAL_ACCOUNT];
  return typeof id === 'string' && id !== '' ? id : undefined;
}
