import { createEffect } from 'solid-js';
import type { DataClient } from '../data/client';
import type { Bus } from '../sync/bus';

/**
 * Reads the balances and orders of accounts that came back at once. While a key
 * source does not answer (a locked vault), reads of its accounts fail, and the
 * next poll of a balance can be half a minute away.
 */
export function refreshRecovered(bus: Pick<Bus, 'accounts' | 'accountsUnavailable'>, data: Pick<DataClient, 'refreshAccount'>): void {
  createEffect(
    () => ({ ids: bus.accounts().map((a) => a.id), missing: (bus.accountsUnavailable() ?? []).length > 0 }),
    (now, before) => {
      if (!before?.missing) return;
      const had = new Set(before.ids);
      for (const id of now.ids) if (!had.has(id)) data.refreshAccount(id);
    },
  );
}
