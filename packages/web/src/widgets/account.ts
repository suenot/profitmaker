import { createMemo, onCleanup, type Accessor } from 'solid-js';
import type { AccountHandle, AccountKey, DataClient } from '../data/client';

/**
 * A DataClient account handle (own orders, positions, fills, balances), released
 * when the key changes or the widget unmounts. The key is compared by value,
 * so a renamed group does not start a new poll.
 */
export function useAccountHandle(data: DataClient, key: () => AccountKey | null): Accessor<AccountHandle | null> {
  const id = createMemo(() => {
    const k = key();
    return k ? JSON.stringify([k.account_id, k.exchange, k.market ?? null, k.type, k.wallet ?? null, k.symbol ?? null, k.since_us ?? null]) : '';
  });
  return createMemo(() => {
    const k = id();
    if (!k) return null;
    const [account_id, exchange, market, type, wallet, symbol, since_us] = JSON.parse(k) as [
      string,
      string,
      AccountKey['market'] | null,
      AccountKey['type'],
      string | null,
      string | null,
      number | null,
    ];
    const handle = data.account({
      account_id,
      exchange,
      type,
      ...(market ? { market } : {}),
      ...(wallet ? { wallet } : {}),
      ...(symbol ? { symbol } : {}),
      ...(since_us !== null ? { since_us } : {}),
    });
    onCleanup(() => handle.release());
    return handle;
  });
}
