import type { ExchangeKeys } from './types';

/** How long keys stay in memory after they were read to sign a request. */
export const KEY_TTL_MS = 60_000;

/** Keys kept in memory for a short time, so a busy account does not read its store for every request. */
export class KeyCache {
  private readonly kept = new Map<string, { keys: ExchangeKeys; until: number }>();
  /** Grows with each change of kept keys: a read that began before it does not fill the cache with the old ones. */
  private changes = 0;

  constructor(
    private readonly ttlMs: number = KEY_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  async get(id: string, read: () => Promise<ExchangeKeys>): Promise<ExchangeKeys> {
    // Expired keys leave memory on the next read of any account, not only on their own.
    const at = this.now();
    for (const [k, v] of this.kept) if (v.until <= at) this.kept.delete(k);
    const hit = this.kept.get(id);
    if (hit) return hit.keys;
    const before = this.changes;
    const keys = await read();
    if (before === this.changes) this.kept.set(id, { keys, until: this.now() + this.ttlMs });
    return keys;
  }

  /** The keys of this account changed, or are gone. */
  forget(id: string): void {
    this.changes += 1;
    this.kept.delete(id);
  }

  clear(): void {
    this.changes += 1;
    this.kept.clear();
  }
}
