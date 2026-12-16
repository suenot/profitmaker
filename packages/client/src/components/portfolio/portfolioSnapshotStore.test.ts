import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { HOUR_US, SNAPSHOT_RETENTION_US } from './portfolioHistory';
import { createIdbSnapshotStore } from './portfolioSnapshotStore';

describe('IndexedDB snapshot store (#39)', () => {
  it('keeps snapshots per user, in time order, and prunes past the retention window', async () => {
    const store = createIdbSnapshotStore(indexedDB);
    const t = 1_800_000_000_000_000;
    await store.add('u1', { ts_us: t - SNAPSHOT_RETENTION_US - 1, total_usd: 1 });
    await store.add('u1', { ts_us: t, total_usd: 3 });
    await store.add('u2', { ts_us: t - HOUR_US, total_usd: 9 });
    await store.add('u1', { ts_us: t - HOUR_US, total_usd: 2 });

    expect(await store.list('u1', 0)).toEqual([
      { ts_us: t - HOUR_US, total_usd: 2 },
      { ts_us: t, total_usd: 3 },
    ]);
    expect(await store.list('u1', t)).toEqual([{ ts_us: t, total_usd: 3 }]);
    expect(await store.list('u2', 0)).toEqual([{ ts_us: t - HOUR_US, total_usd: 9 }]);

    // A second store on the same database sees the same rows.
    expect(await createIdbSnapshotStore(indexedDB).list('u1', 0)).toHaveLength(2);
  });
});
