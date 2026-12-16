import { describe, expect, it } from 'vitest';
import {
  HOUR_US,
  SNAPSHOT_RETENTION_US,
  formatPct,
  formatUsd,
  isSnapshotDue,
  localDayStartUs,
  nowUs,
  sumPortfolio,
  todayChange,
} from './portfolioHistory';
import { createMemorySnapshotStore } from './portfolioSnapshotStore';

const at = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min).getTime() * 1000;

describe('portfolio history (#39)', () => {
  it('stores time as integer microseconds', () => {
    expect(nowUs(1_700_000_000_123)).toBe(1_700_000_000_123_000);
    expect(localDayStartUs(at(2026, 12, 16, 15, 30))).toBe(at(2026, 12, 16, 0));
  });

  it('takes a snapshot once an hour', () => {
    const t = at(2026, 12, 16, 10);
    expect(isSnapshotDue(undefined, t)).toBe(true);
    expect(isSnapshotDue(t - HOUR_US + 1, t)).toBe(false);
    expect(isSnapshotDue(t - HOUR_US, t)).toBe(true);
  });

  it("measures today's change from yesterday's last snapshot", () => {
    const now = at(2026, 12, 16, 15);
    const snaps = [
      { ts_us: at(2026, 12, 15, 9), total_usd: 900 },
      { ts_us: at(2026, 12, 15, 23), total_usd: 2_000 },
      { ts_us: at(2026, 12, 16, 1), total_usd: 1_500 },
    ];
    expect(todayChange(snaps, 1_990, now)).toEqual({ change: -10, pct: -0.5, since_us: at(2026, 12, 15, 23) });
  });

  it("falls back to today's first snapshot and ignores older days", () => {
    const now = at(2026, 12, 16, 15);
    const snaps = [
      { ts_us: at(2026, 12, 13, 23), total_usd: 50 },
      { ts_us: at(2026, 12, 16, 9), total_usd: 1_000 },
      { ts_us: at(2026, 12, 16, 3), total_usd: 800 },
    ];
    expect(todayChange(snaps, 1_000, now)).toEqual({ change: 200, pct: 25, since_us: at(2026, 12, 16, 3) });
    expect(todayChange([snaps[0]], 1_000, now)).toBeNull();
    expect(todayChange([{ ts_us: at(2026, 12, 16, 3), total_usd: 0 }], 5, now)).toEqual({ change: 5, since_us: at(2026, 12, 16, 3) });
  });

  it('sums priced values, counting unpriced ones and waiting for loading ones', () => {
    expect(sumPortfolio([{ value: 10, loading: false }, { loading: false }, { value: 2.5, loading: false }]))
      .toEqual({ total: 12.5, loading: false, unpriced: 1 });
    expect(sumPortfolio([{ value: 10, loading: false }, { loading: true }]).loading).toBe(true);
  });

  it('formats USD and signed changes', () => {
    expect(formatUsd(2059.624)).toBe('2,059.62 USD');
    expect(formatUsd(-1.24, true)).toBe('-1.24 USD');
    expect(formatUsd(3, true)).toBe('+3.00 USD');
    expect(formatPct(-0.0602)).toBe('-0.06%');
  });

  it('keeps snapshots per user and prunes past the retention window', async () => {
    const store = createMemorySnapshotStore();
    const t = at(2026, 12, 16, 10);
    await store.add('u1', { ts_us: t - SNAPSHOT_RETENTION_US - 1, total_usd: 1 });
    await store.add('u1', { ts_us: t - HOUR_US, total_usd: 2 });
    await store.add('u2', { ts_us: t - HOUR_US, total_usd: 9 });
    await store.add('u1', { ts_us: t, total_usd: 3 });
    expect(await store.list('u1', 0)).toEqual([
      { ts_us: t - HOUR_US, total_usd: 2 },
      { ts_us: t, total_usd: 3 },
    ]);
    expect(await store.list('u1', t)).toEqual([{ ts_us: t, total_usd: 3 }]);
  });
});
