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

  /**
   * Register a provider factory. `moduleId` is set when the provider comes from
   * an installed module (used for auto-unregister on module stop and for the
   * owner shown by providers.list).
   */
  register(factory: ServerProviderFactory, moduleId?: string): void {
    if (this.registrations.has(factory.id)) {
      throw new Error(`provider '${factory.id}' is already registered`);
    }
    if (moduleId) {
      if (factory.supportedExchanges === '*') {
        throw new Error(
          `module '${moduleId}' provider '${factory.id}': supportedExchanges '*' is not allowed for module providers; list exchanges explicitly`,
        );
      }
      if (!Number.isFinite(factory.priority) || factory.priority < MIN_MODULE_PROVIDER_PRIORITY) {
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
    return true;
  }

  /** Remove every provider owned by a module (called on module stop/disable). */
  unregisterModule(moduleId: string): string[] {
    const removed: string[] = [];
    for (const [providerId, registration] of this.registrations) {
      if (registration.moduleId === moduleId) {
        this.registrations.delete(providerId);
        registration.removal.abort();
        removed.push(providerId);
      }
    }
    return removed;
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
