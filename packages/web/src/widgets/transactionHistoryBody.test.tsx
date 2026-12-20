import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { ExchangeAccount, LedgerEntry } from '@profitmaker/types/contract';
import TransactionHistoryBody from './transactions/TransactionHistory';
import { LEDGER_LIMIT } from './transactions/ledger';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const A1: ExchangeAccount = { id: 'acc-7f3a', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const A2: ExchangeAccount = { id: 'acc-9c1d', exchange: 'bybit', label: null, read_only: true, access_level: 'read', shared: false };
const HOUR_US = 3_600_000_000;
const nowUs = () => Date.now() * 1000;
const mov = (id: string, o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id, type: 'trade', direction: 'out', currency: 'USDT', amount: 10, balance_after: null, fee: null, status: 'ok',
  reference_id: null, wallet: null, ts_us: (nowUs() - HOUR_US) as never, ts_precision: 'ms', ...o,
});
const ledger = (entries: LedgerEntry[]) => ({ account_id: 'x', exchange: 'binance', entries });

type Wallets = Partial<Record<'spot' | 'futures' | 'funding', LedgerEntry[] | Error>>;
function fakeBus(by: Record<string, Wallets>) {
  return vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name !== 'account.ledger') throw new Error(name);
    const wallet = (input.wallet as string | undefined) ?? (input.market as string);
    const answer = by[input.account_id as string]?.[wallet as keyof Wallets] ?? [];
    if (answer instanceof Error) throw answer;
    return ledger(answer);
  });
}

async function settle() {
  for (let i = 0; i < 4; i++) await tick();
  flush();
}

function setup(o: { by?: Record<string, Wallets>; accounts?: ExchangeAccount[]; signedIn?: boolean; query?: ReturnType<typeof fakeBus> } = {}) {
  const query = o.query ?? fakeBus(o.by ?? {});
  const [owner, setOwner] = createSignal<string | null>('u1');
  const [accounts] = createSignal<readonly ExchangeAccount[]>(o.accounts ?? [A1]);
  const portfolio = { owner, accounts: () => (owner() === 'u1' ? accounts() : []), signedIn: () => o.signedIn ?? true };
  const f = fakeData();
  const { env } = envFor('transactionHistory', {}, f.data, { bus: { query } as never, tz: 'utc', portfolio: portfolio as never });
  render(() => <TransactionHistoryBody {...env} />);
  return { query, setOwner };
}

const shown = () => [...document.querySelectorAll('[data-pm-movement]')].map((e) => e.textContent);

describe('Transaction History body', () => {
  it('asks to sign in, then for an account', () => {
    setup({ signedIn: false });
    expect(screen.getByText('Not signed in')).toBeTruthy();
    cleanup();
    setup({ accounts: [] });
    expect(screen.getByText('No exchange accounts')).toBeTruthy();
  });

  it('reads every wallet of every account and lists movements newest first, once each, with the account name', async () => {
    const shared = mov('m-shared', { type: 'deposit', direction: 'in', amount: 500, ts_us: (nowUs() - 3 * HOUR_US) as never });
    const { query } = setup({
      accounts: [A1, A2],
      by: {
        'acc-7f3a': { spot: [shared, mov('m-fee', { type: 'fee', amount: 0.1, ts_us: (nowUs() - 2 * HOUR_US) as never })], futures: [shared], funding: [mov('m-fund', { type: 'transfer', direction: 'in', amount: 50 })] },
        'acc-9c1d': { spot: [mov('m-by', { currency: 'BTC', amount: 0.002, direction: 'in', ts_us: (nowUs() - 30 * 60_000_000) as never })] },
      },
    });
    await settle();
    const calls = query.mock.calls.map(([, i]) => [i.account_id, i.wallet ?? i.market, i.limit]);
    expect(calls).toHaveLength(6);
    expect(calls).toContainEqual(['acc-7f3a', 'funding', LEDGER_LIMIT]);
    const rows = shown();
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain('+0.002 BTC');
    expect(rows[0]).toContain('bybit • spot');
    expect(rows[1]).toContain('Transfer');
    expect(rows[1]).toContain('binance • Paper Binance • funding');
    expect(rows.at(-1)).toContain('Deposit');
    expect(rows.join()).not.toContain('acc-7f3a');
  });

  it('filters by the search and says when nothing matches', async () => {
    setup({ by: { 'acc-7f3a': { spot: [mov('a', { type: 'deposit', direction: 'in' }), mov('b')] } } });
    await settle();
    fireEvent.input(screen.getByLabelText('Search transactions'), { target: { value: 'deposit' } });
    flush();
    expect(shown()).toHaveLength(1);
    fireEvent.input(screen.getByLabelText('Search transactions'), { target: { value: 'nothing like it' } });
    flush();
    expect(screen.getByText('No matches')).toBeTruthy();
  });

  it('says which account could not be read, and shows the error with a retry when none could', async () => {
    setup({ accounts: [A1, A2], by: { 'acc-7f3a': { spot: [mov('a')] }, 'acc-9c1d': { spot: new Error('keys revoked'), futures: new Error('no futures') } } });
    await settle();
    expect(screen.getByText('Could not read bybit: keys revoked')).toBeTruthy();
    // A wallet that never answered (no futures on that exchange) is not reported.
    expect(screen.queryByText(/no futures/)).toBeNull();
    cleanup();
    const { query } = setup({ by: { 'acc-7f3a': { spot: new Error('keys revoked') } } });
    await settle();
    expect(screen.getByText('Error: keys revoked')).toBeTruthy();
    fireEvent.click(screen.getByText('Retry'));
    await settle();
    expect(query.mock.calls).toHaveLength(6);
  });

  it('says when a wallet answered the full count', async () => {
    setup({ by: { 'acc-7f3a': { spot: Array.from({ length: LEDGER_LIMIT }, (_, i) => mov(`m${i}`)) } } });
    await settle();
    expect(screen.getByText(`The latest ${LEDGER_LIMIT} movements of each wallet are shown`)).toBeTruthy();
  });

  it('shows no movements of another identity after a switch', async () => {
    const { setOwner } = setup({ by: { 'acc-7f3a': { spot: [mov('a')] } } });
    await settle();
    expect(shown()).toHaveLength(1);
    setOwner('u2');
    flush();
    expect(screen.getByText('No exchange accounts')).toBeTruthy();
  });
});
