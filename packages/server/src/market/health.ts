import { usFromMs, type ProviderHealth, type TsUs } from '@profitmaker/types/contract';

/** Consecutive failures that take a provider out of rotation. */
export const DOWN_AFTER_FAILURES = 3;
export const COOLDOWN_BASE_MS = 30_000;
export const COOLDOWN_MAX_MS = 5 * 60_000;

interface Record_ {
  failures: number;
  lastOkMs: number | null;
  lastError: string | null;
  lastErrorMs: number | null;
  retryAtMs: number | null;
}

/**
 * Health of providers, kept per provider and exchange: binance failing says
 * nothing about bybit on the same provider. After DOWN_AFTER_FAILURES failures
 * in a row a provider is down for a cooldown that doubles per further failure
 * (30 s up to 5 min); the first success makes it ok again.
 */
export class HealthTracker {
  private records = new Map<string, Record_>();

  constructor(private readonly nowMs: () => number = Date.now) {}

  private key(provider: string, exchange: string): string {
    return `${provider}|${exchange}`;
  }

  private record(provider: string, exchange: string): Record_ {
    const key = this.key(provider, exchange);
    let rec = this.records.get(key);
    if (!rec) {
      rec = { failures: 0, lastOkMs: null, lastError: null, lastErrorMs: null, retryAtMs: null };
      this.records.set(key, rec);
    }
    return rec;
  }

  success(provider: string, exchange: string): void {
    const rec = this.record(provider, exchange);
    rec.failures = 0;
    rec.retryAtMs = null;
    rec.lastOkMs = this.nowMs();
  }

  failure(provider: string, exchange: string, message: string): void {
    const rec = this.record(provider, exchange);
    rec.failures += 1;
    rec.lastError = message;
    rec.lastErrorMs = this.nowMs();
    if (rec.failures >= DOWN_AFTER_FAILURES) {
      const cooldown = Math.min(COOLDOWN_BASE_MS * 2 ** (rec.failures - DOWN_AFTER_FAILURES), COOLDOWN_MAX_MS);
      rec.retryAtMs = rec.lastErrorMs + cooldown;
    }
  }

  /** Down: skip the provider for this exchange until its cooldown ends. */
  isDown(provider: string, exchange: string): boolean {
    const rec = this.records.get(this.key(provider, exchange));
    return rec?.retryAtMs != null && rec.retryAtMs > this.nowMs();
  }

  /** Health of one provider and exchange. */
  of(provider: string, exchange: string): ProviderHealth {
    return this.toHealth(this.records.get(this.key(provider, exchange)));
  }

  /** Health of a provider across exchanges: the worst status, the latest error, the soonest retry. */
  summary(provider: string): ProviderHealth {
    const prefix = `${provider}|`;
    const all = [...this.records].filter(([key]) => key.startsWith(prefix)).map(([, rec]) => this.toHealth(rec));
    if (all.length === 0) return this.toHealth(undefined);
    const rank = { ok: 0, degraded: 1, down: 2 } as const;
    const latest = <K extends keyof ProviderHealth>(field: K, pick: (a: number, b: number) => boolean) =>
      all.reduce<ProviderHealth | null>((best, h) => {
        const v = h[field] as number | null;
        if (v === null) return best;
        const b = best === null ? null : (best[field] as number | null);
        return b === null || pick(v, b) ? h : best;
      }, null);
    const errored = latest('last_error_ts_us', (a, b) => a > b);
    return {
      status: all.reduce((w, h) => (rank[h.status] > rank[w] ? h.status : w), 'ok' as ProviderHealth['status']),
      consecutive_failures: Math.max(...all.map((h) => h.consecutive_failures)),
      last_ok_ts_us: latest('last_ok_ts_us', (a, b) => a > b)?.last_ok_ts_us ?? null,
      last_error: errored?.last_error ?? null,
      last_error_ts_us: errored?.last_error_ts_us ?? null,
      retry_at_ts_us: latest('retry_at_ts_us', (a, b) => a < b)?.retry_at_ts_us ?? null,
    };
  }

  private toHealth(rec: Record_ | undefined): ProviderHealth {
    if (!rec) {
      return { status: 'ok', consecutive_failures: 0, last_ok_ts_us: null, last_error: null, last_error_ts_us: null, retry_at_ts_us: null };
    }
    const down = rec.retryAtMs !== null && rec.retryAtMs > this.nowMs();
    const status = down ? 'down' : rec.failures > 0 ? 'degraded' : 'ok';
    const us = (ms: number | null): TsUs | null => (ms === null ? null : usFromMs(ms));
    return {
      status,
      consecutive_failures: rec.failures,
      last_ok_ts_us: us(rec.lastOkMs),
      last_error: rec.lastError,
      last_error_ts_us: us(rec.lastErrorMs),
      retry_at_ts_us: down ? us(rec.retryAtMs) : null,
    };
  }
}
