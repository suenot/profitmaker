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

/**
 * Providers written against the module SDK: the built-in 'ccxt' (or the demo
 * market) and those of installed modules (e.g. a Rust napi binding). The market
 * registry (market/index.ts) reads them from here and decides who answers.
 */
class ServerProviderRegistry {
  private factories = new Map<string, ServerProviderFactory>();
  /** Maps providerId → owning module id, for auto-unregister + listing. */
  private moduleOwners = new Map<string, string>();

  /**
   * Register a provider factory. `moduleId` is set when the provider comes from
   * an installed module (used for auto-unregister on module stop and for the
   * owner shown by providers.list).
   */
  register(factory: ServerProviderFactory, moduleId?: string): void {
    if (this.factories.has(factory.id)) {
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
    this.factories.set(factory.id, factory);
    if (moduleId) this.moduleOwners.set(factory.id, moduleId);
  }

  /**
   * Remove a provider. When `moduleId` is given the removal is scoped to that
   * module's own providers — a module must not be able to unregister the
   * built-in 'ccxt' provider or another module's provider (which would let it
   * take over the id on re-register).
   */
  unregister(id: string, moduleId?: string): boolean {
    if (moduleId && this.moduleOwners.get(id) !== moduleId) return false;
    this.moduleOwners.delete(id);
    return this.factories.delete(id);
  }

  /** Remove every provider owned by a module (called on module stop/disable). */
  unregisterModule(moduleId: string): string[] {
    const removed: string[] = [];
    for (const [providerId, owner] of this.moduleOwners) {
      if (owner === moduleId) {
        this.factories.delete(providerId);
        this.moduleOwners.delete(providerId);
        removed.push(providerId);
      }
    }
    return removed;
  }

  has(id: string): boolean {
    return this.factories.has(id);
  }

  /** Every registered factory with the module that owns it, if any (for the v2 registry). */
  entries(): Array<{ factory: ServerProviderFactory; moduleId?: string }> {
    return Array.from(this.factories.values()).map((factory) => ({ factory, moduleId: this.moduleOwners.get(factory.id) }));
  }

}

/** Process-wide singleton registry. */
export const providerRegistry = new ServerProviderRegistry();
export type { ServerProviderRegistry };