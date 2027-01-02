import type { ServerProviderFactory } from '@profitmaker/types';

/**
 * Priority of the built-in 'ccxt' provider (see ./ccxtProvider). The lower
 * number is tried first (market/registry.ts), so anything below this outranks
 * the built-in.
 */
export const BUILTIN_PROVIDER_PRIORITY = 100;

/**
 * A module-supplied provider must never be able to outrank the built-in, and
 * must never claim every exchange. Either would let an installed third-party
 * module silently become the default provider for every exchange request and
 * receive the decrypted apiKey/secret of every user (ProviderRequestConfig
 * carries plaintext credentials). Modules opt in per exchange, below the
 * built-in: they serve what the built-in does not.
 */
const MIN_MODULE_PROVIDER_PRIORITY = BUILTIN_PROVIDER_PRIORITY + 1;
/** The server in Rust keeps it in 32 bits. */
const MAX_PROVIDER_PRIORITY = 2 ** 32 - 1;

/**
 * Ids of the providers that a server brings itself, this one or the one in
 * Rust. A module that took such an id would answer the requests that name it.
 */
const SERVER_PROVIDER_IDS = ['ccxt', 'ccxt-accounts', 'demo', 'tradersdk'];

/** One registered provider and the signal that tells its consumers it is gone. */
export interface RegisteredProvider {
  factory: ServerProviderFactory;
  moduleId?: string;
  /** Aborted when the registration is removed (module stop/disable or explicit unregister). */
  removed: AbortSignal;
}

interface Registration {
  factory: ServerProviderFactory;
  moduleId?: string;
  removal: AbortController;
}

/**
 * Providers written against the module SDK: the built-in 'ccxt' (or the demo
 * market) and those of installed modules (e.g. a Rust napi binding). The market
 * registry (market/index.ts) reads them from here and decides who answers.
 */
export class ServerProviderRegistry {
  private registrations = new Map<string, Registration>();
  /** Called after every registration and removal. */
  onChange: (() => void) | undefined;

  /**
   * Register a provider factory. `moduleId` is set when the provider comes from
   * an installed module (used for auto-unregister on module stop and for the
   * owner shown by providers.list).
   */
  register(factory: ServerProviderFactory, moduleId?: string): void {
    if (moduleId && SERVER_PROVIDER_IDS.includes(factory.id)) {
      throw new Error(`module '${moduleId}': the provider id '${factory.id}' belongs to the server`);
    }
    if (this.registrations.has(factory.id)) {
      throw new Error(`provider '${factory.id}' is already registered`);
    }
    if (moduleId) {
      if (factory.supportedExchanges === '*') {
        throw new Error(
          `module '${moduleId}' provider '${factory.id}': supportedExchanges '*' is not allowed for module providers; list exchanges explicitly`,
        );
      }
      if (!Number.isInteger(factory.priority) || factory.priority > MAX_PROVIDER_PRIORITY) {
        throw new Error(
          `module '${moduleId}' provider '${factory.id}': priority must be a whole number up to ${MAX_PROVIDER_PRIORITY} (got ${factory.priority})`,
        );
      }
      if (factory.priority < MIN_MODULE_PROVIDER_PRIORITY) {
        throw new Error(
          `module '${moduleId}' provider '${factory.id}': priority must be >= ${MIN_MODULE_PROVIDER_PRIORITY} (got ${factory.priority}); module providers cannot outrank the built-in provider`,
        );
      }
    }
    this.registrations.set(factory.id, {
      factory,
      ...(moduleId ? { moduleId } : {}),
      removal: new AbortController(),
    });
    this.onChange?.();
  }

  /**
   * Remove a provider. When `moduleId` is given the removal is scoped to that
   * module's own providers — a module must not be able to unregister the
   * built-in 'ccxt' provider or another module's provider (which would let it
   * take over the id on re-register).
   */
  unregister(id: string, moduleId?: string): boolean {
    const registration = this.registrations.get(id);
    if (!registration) return false;
    if (moduleId && registration.moduleId !== moduleId) return false;
    this.registrations.delete(id);
    registration.removal.abort();
    this.onChange?.();
    return true;
  }

  /** Remove every provider owned by a module (called on module stop/disable). */
  unregisterModule(moduleId: string): string[] {
    const owned = this.entries().filter((entry) => entry.moduleId === moduleId).map((entry) => entry.factory.id);
    return owned.filter((id) => this.unregister(id, moduleId));
  }

  has(id: string): boolean {
    return this.registrations.has(id);
  }

  /** Every registered factory with its module and removal signal (for the v2 registry). */
  entries(): RegisteredProvider[] {
    return Array.from(this.registrations.values()).map(({ factory, moduleId, removal }) => ({
      factory,
      ...(moduleId ? { moduleId } : {}),
      removed: removal.signal,
    }));
  }
}

/** Process-wide singleton registry. */
export const providerRegistry = new ServerProviderRegistry();
