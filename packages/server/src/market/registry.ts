import type { DataType, Market, ProviderInfo } from '@profitmaker/types/contract';
import { allowsFailover, ContractError, countsAgainstHealth, toContractError } from './errors';
import { HealthTracker } from './health';
import type { MarketProvider } from './provider';

export interface ResolveRequest {
  exchange: string;
  market: Market;
  /** Omitted: any provider of the exchange and market (symbol lists, market info). */
  dataType?: DataType;
  /** Pin one provider: no failover. */
  provider?: string;
  /** What for: an answer to a request (the default) or a live stream, which a provider of answers can also feed by polling. */
  mode?: 'fetch' | 'stream';
}

export interface Resolved<T> {
  value: T;
  provider: string;
}

/**
 * Chooses the provider of a request. It does not own providers: `source`
 * lists them on every call, so module providers that come and go
 * (providers/registry.ts) show up here at once. Picks by capabilities, then health, then priority, and
 * fails over to the next candidate when one fails for a reason another
 * provider might not have.
 */
export class MarketRegistry {
  readonly health: HealthTracker;

  constructor(
    private readonly source: () => MarketProvider[],
    health?: HealthTracker,
  ) {
    this.health = health ?? new HealthTracker();
  }

  providers(): MarketProvider[] {
    return [...this.source()].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  }

  get(id: string): MarketProvider | undefined {
    return this.source().find((p) => p.id === id);
  }

  /** Public listing for GET /api/v2/providers. */
  info(): ProviderInfo[] {
    return this.providers().map((p) => ({
      id: p.id,
      display_name: p.displayName,
      kind: p.kind,
      priority: p.priority,
      ...(p.moduleId ? { module_id: p.moduleId } : {}),
      capabilities: p.capabilities(),
      health: this.health.summary(p.id),
    }));
  }

  /** Does the provider claim this exchange, market and data type? */
  serves(provider: MarketProvider, req: ResolveRequest): boolean {
    const caps = provider.capabilities();
    // An id that a provider of '*' does not know is left to the others: an order is offered to the first provider only.
    if (caps.exchanges === '*' ? provider.knows?.(req.exchange) === false : !caps.exchanges.includes(req.exchange)) return false;
    if (!caps.markets.includes(req.market)) return false;
    // Symbol lists and market info come from providers that answer requests: a stream knows only its own few.
    if (req.dataType === undefined) return Object.values(caps.data).some((support) => support?.fetch);
    const support = caps.data[req.dataType];
    if (!support) return false;
    return support.fetch || (req.mode === 'stream' && support.stream !== null);
  }

  /**
   * Providers worth returning to while `current` stands in: they serve the
   * request with a better priority. Nothing beats a pinned provider.
   */
  better(req: ResolveRequest, current: string): MarketProvider[] {
    if (req.provider !== undefined) return [];
    const serving = this.providers().filter((p) => this.serves(p, req));
    return serving.slice(0, Math.max(0, serving.findIndex((p) => p.id === current)));
  }

  /**
   * Providers to try, in order: those that serve the request and are not down,
   * by priority; then the down ones, as a last resort rather than no answer.
   * A pinned provider is the only candidate and must exist.
   */
  candidates(req: ResolveRequest): MarketProvider[] {
    if (req.provider !== undefined) {
      const pinned = this.get(req.provider);
      if (!pinned) throw ContractError.of('NOT_FOUND', `provider '${req.provider}' is not registered`);
      if (!this.serves(pinned, req)) {
        throw ContractError.of('NO_PROVIDER', `provider '${req.provider}' does not serve ${req.dataType ?? 'data'} for ${req.exchange} ${req.market}`);
      }
      return [pinned];
    }
    const serving = this.providers().filter((p) => this.serves(p, req));
    const up = serving.filter((p) => !this.health.isDown(p.id, req.exchange));
    const down = serving.filter((p) => this.health.isDown(p.id, req.exchange));
    return [...up, ...down];
  }

  /**
   * Run `fn` on the first candidate only, never failing over: an action that
   * must not happen twice (an order) is not retried on another provider,
   * which could repeat it after a timeout that hid a success.
   */
  async callOnce<T>(req: ResolveRequest, fn: (provider: MarketProvider) => Promise<T>): Promise<Resolved<T>> {
    const [provider] = this.candidates(req);
    if (!provider) throw ContractError.of('NO_PROVIDER', `no provider serves ${req.dataType ?? 'data'} for ${req.exchange} ${req.market}`);
    try {
      const value = await fn(provider);
      this.health.success(provider.id, req.exchange);
      return { value, provider: provider.id };
    } catch (error) {
      const failure = toContractError(error, provider.id);
      if (countsAgainstHealth(failure.body.code)) this.health.failure(provider.id, req.exchange, failure.body.code);
      throw failure;
    }
  }

  /**
   * Run `fn` on the first candidate that answers. Health is recorded per
   * provider and exchange; the last error is thrown when every candidate fails.
   */
  async call<T>(req: ResolveRequest, fn: (provider: MarketProvider) => Promise<T>): Promise<Resolved<T>> {
    const candidates = this.candidates(req);
    if (candidates.length === 0) {
      throw ContractError.of('NO_PROVIDER', `no provider serves ${req.dataType ?? 'data'} for ${req.exchange} ${req.market}`);
    }
    let last: ContractError | undefined;
    for (const provider of candidates) {
      try {
        const value = await fn(provider);
        this.health.success(provider.id, req.exchange);
        return { value, provider: provider.id };
      } catch (error) {
        const failure = toContractError(error, provider.id);
        if (countsAgainstHealth(failure.body.code)) this.health.failure(provider.id, req.exchange, failure.body.code);
        last = failure;
        if (!allowsFailover(failure.body.code)) throw failure;
      }
    }
    throw last!;
  }
}
