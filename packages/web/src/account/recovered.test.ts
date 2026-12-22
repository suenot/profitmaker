import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import type { ExchangeAccount, ExchangeAccounts } from '@profitmaker/types/contract';
import { refreshRecovered } from './recovered';

const account = (id: string): ExchangeAccount => ({ id, exchange: 'okx', label: id, read_only: false }) as ExchangeAccount;

function setup(ids: string[], locked: boolean) {
  const down = [{ source: 'keybook', label: 'KeyBook', message: 'KeyBook is locked' }] as ExchangeAccounts['unavailable'];
  return createRoot((dispose) => {
    const [accounts, setAccounts] = createSignal(ids.map(account));
    const [unavailable, setUnavailable] = createSignal<ExchangeAccounts['unavailable'] | null>(locked ? down : []);
    const refreshAccount = vi.fn();
    refreshRecovered({ accounts, accountsUnavailable: unavailable } as never, { refreshAccount });
    const list = (next: string[], stillLocked: boolean) => {
      setAccounts(next.map(account));
      setUnavailable(stillLocked ? down : []);
      flush();
    };
    flush();
    return { list, refreshAccount, dispose };
  });
}

describe('refreshRecovered', () => {
  it('reads the accounts of a source that answers again, and only those', () => {
    const s = setup(['db:1'], true);
    s.list(['db:1', 'keybook:1', 'keybook:2'], false);
    expect(s.refreshAccount.mock.calls).toEqual([['keybook:1'], ['keybook:2']]);
    s.dispose();
  });

  it('does nothing while the source is still down or when an account is added', () => {
    const down = setup(['db:1'], true);
    down.list(['db:1'], true);
    expect(down.refreshAccount).not.toHaveBeenCalled();
    down.dispose();
    const added = setup(['db:1'], false);
    added.list(['db:1', 'db:2'], false);
    expect(added.refreshAccount).not.toHaveBeenCalled();
    added.dispose();
  });
});
