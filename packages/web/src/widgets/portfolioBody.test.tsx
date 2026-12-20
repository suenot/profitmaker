import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import { createPortfolio } from '../portfolio/service';
import { ApiError } from '../server/http';
import { createMemorySnapshotStore } from '../portfolio/snapshots';
import { BalanceFooter } from '../shell/BalanceFooter';
import PortfolioBody from './portfolio/Portfolio';
import PortfolioSettings from './portfolio/PortfolioSettings';
import { sectorPath, slices } from './portfolio/donut';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const A1: ExchangeAccount = { id: 'a1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const bal = (rows: [string, number][]) => ({ account_id: 'a1', exchange: 'binance', wallet: null, ts_us: 1, ts_precision: 'ms', balances: rows.map(([currency, total]) => ({ currency, free: total, used: 0, total })) });

/** An exchange whose funding wallet is not separate answers the funding read with the spot wallet (the default here). */
function fakeBus(o: { spot?: [string, number][]; futures?: [string, number][] | Error; funding?: [string, number][] | Error; spotFails?: boolean } = {}) {
  return vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'account.balances') {
      if (input.wallet === 'funding' && o.funding) {
        if (o.funding instanceof Error) throw o.funding;
        return bal(o.funding);
      }
      if (input.market === 'futures') {
        if (o.futures instanceof Error) throw o.futures;
        return bal(o.futures ?? [['USDT', 50]]);
      }
      if (o.spotFails) throw new Error('keys revoked');
      return bal(o.spot ?? [['BTC', 0.2], ['USDT', 100], ['DUST', 1]]);
    }
    if (name === 'market.symbols') return { exchange: 'binance', market: 'spot', symbols: ['BTC/USDT', 'DUST/USDT'] };
    if (name === 'market.ticker') return { bid: input.symbol === 'BTC/USDT' ? 1000 : 0.5 };
    throw new Error(name);
  });
}

async function settle() {
  for (let i = 0; i < 4; i++) await tick();
  flush();
}

/** A portfolio of user u1, whose accounts the bus loaded (the owner can be switched). */
function mk(query: ReturnType<typeof fakeBus> | ((...a: never[]) => unknown), accounts: () => readonly ExchangeAccount[], o: { signedIn?: boolean; owner?: () => string | null } = {}) {
  return createPortfolio({ bus: { query, accounts, accountsOwner: () => 'u1' } as never, owner: o.owner ?? (() => 'u1'), signedIn: () => o.signedIn ?? true });
}

function setup(o: { accounts?: ExchangeAccount[]; signedIn?: boolean; config?: Record<string, unknown>; bus?: ReturnType<typeof fakeBus> } = {}) {
  const query = o.bus ?? fakeBus();
  const f = fakeData();
  const { env, writes } = envFor('portfolio', o.config ?? {}, f.data);
  const [accounts, setAccounts] = createSignal<readonly ExchangeAccount[]>(o.accounts ?? [A1]);
  const [owner, setOwner] = createSignal<string | null>('u1');
  render(() => <PortfolioBody {...env} portfolio={mk(query, accounts, { signedIn: o.signedIn, owner })} />);
  return { query, writes, setAccounts, setOwner };
}

const reads = (q: ReturnType<typeof fakeBus>) =>
  q.mock.calls.filter(([n]) => n === 'account.balances').map(([, i]) => (i as { market: string; wallet?: string }).wallet ?? (i as { market: string }).market);

describe('Balance body', () => {
  it('asks to sign in, then for an account', async () => {
    setup({ signedIn: false });
    expect(screen.getByText('Not signed in')).toBeTruthy();
    cleanup();
    setup({ accounts: [] });
    expect(screen.getByText('No exchange accounts')).toBeTruthy();
  });

  it('reads the spot, derivatives and funding wallets and values them in USD', async () => {
    const { query } = setup();
    await settle();
    // The funding read repeats the spot wallet here, so it is not counted.
    expect(reads(query).sort()).toEqual(['funding', 'futures', 'spot']);
    // BTC 0.2 × 1000 + USDT 100 + 50 + DUST 1 × 0.5.
    expect(document.querySelector('[data-pm-portfolio-total]')!.textContent).toBe('$350.50');
    expect([...document.querySelectorAll('[data-pm-asset]')].map((e) => e.getAttribute('data-pm-asset'))).toEqual(['BTC', 'USDT', 'DUST']);
    expect(document.querySelector('[data-pm-portfolio-donut]')!.querySelectorAll('path')).toHaveLength(3);
  });

  it('opens an asset into the wallets that hold it', async () => {
    setup();
    await settle();
    fireEvent.click(document.querySelector('[data-pm-asset="USDT"] button')!);
    flush();
    const rows = [...document.querySelectorAll('[data-pm-asset-source]')].map((e) => e.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('spot');
    expect(rows[0]).toContain('66.7%');
    expect(rows[1]).toContain('derivatives');
  });

  it('hides assets under the threshold but keeps them in the total', async () => {
    setup({ config: { minUsd: 1 } });
    await settle();
    expect([...document.querySelectorAll('[data-pm-asset]')].map((e) => e.getAttribute('data-pm-asset'))).toEqual(['BTC', 'USDT']);
    expect(document.querySelector('[data-pm-portfolio-total]')!.textContent).toBe('$350.50');
    expect(screen.getByText('1 assets under $1 hidden')).toBeTruthy();
  });

  it('reads again on Refresh and says which accounts did not load', async () => {
    const { query } = setup({ bus: fakeBus({ spotFails: true, futures: new Error('no futures') }) });
    await settle();
    expect(screen.getByText('1 of 1 accounts not loaded: keys revoked')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Refresh balances'));
    await settle();
    expect(reads(query)).toHaveLength(6);
  });

  it('waits for a wallet whose first read timed out, and skips one the exchange does not have', async () => {
    const timeout = new ApiError('TIMEOUT', 'the exchange did not answer', 504, true);
    const absentWallet = new ApiError('NOT_SUPPORTED', 'no funding wallet', 400, false);
    const late = mk(fakeBus({ funding: timeout }), () => [A1]);
    await late.refresh(Infinity);
    flush();
    expect(late.complete()).toBe(false);
    expect(late.readyAt(Date.now(), 60_000)).toBe(false);
    expect(late.failures().map((f) => [f.wallet, f.cached])).toEqual([['funding', false]]);
    const none = mk(fakeBus({ funding: absentWallet }), () => [A1]);
    await none.refresh(Infinity);
    flush();
    expect(none.complete()).toBe(true);
    expect(none.readyAt(Date.now(), 60_000)).toBe(true);
    expect(none.failures()).toEqual([]);
    setup({ bus: fakeBus({ funding: timeout }) });
    await settle();
    expect(screen.getByText('Could not read Paper Binance (funding): the exchange did not answer. The total leaves it out.')).toBeTruthy();
  });

  it('counts a funding wallet of its own and names it', async () => {
    setup({ bus: fakeBus({ funding: [['USDC', 25]] }) });
    await settle();
    expect(document.querySelector('[data-pm-portfolio-total]')!.textContent).toBe('$375.50');
    fireEvent.click(document.querySelector('[data-pm-asset="USDC"] button')!);
    flush();
    expect(document.querySelector('[data-pm-asset-source]')!.textContent).toContain('funding');
  });

  it('shows no accounts of another identity after a switch', async () => {
    const { setOwner } = setup();
    await settle();
    expect(document.querySelector('[data-pm-portfolio-total]')).toBeTruthy();
    setOwner('u2');
    flush();
    expect(screen.getByText('No exchange accounts')).toBeTruthy();
  });

  it('says when a refresh failed and keeps the last balances', async () => {
    let fail = false;
    const base = fakeBus();
    const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
      if (fail && name === 'account.balances' && input.market === 'spot') throw new Error('rate limited');
      return base(name, input);
    });
    setup({ bus: query as never });
    await settle();
    fail = true;
    fireEvent.click(screen.getByLabelText('Refresh balances'));
    await settle();
    expect(screen.getByText('Refresh failed for Paper Binance (spot): rate limited. Showing the last balances.')).toBeTruthy();
    expect(document.querySelector('[data-pm-portfolio-total]')!.textContent).toBe('$350.50');
  });

  it('saves the dust threshold in the config', () => {
    const f = fakeData();
    const { env, writes } = envFor('portfolio', {}, f.data);
    render(() => <PortfolioSettings {...env} />);
    const input = screen.getByLabelText('Hide assets worth less than (USD)') as HTMLInputElement;
    fireEvent.input(input, { target: { value: '5' } });
    flush();
    fireEvent.blur(input);
    expect(writes).toEqual([{ minUsd: 5 }]);
  });
});

describe('Balance footer', () => {
  it('shows the total and today\'s change and stores the hourly snapshot', async () => {
    const store = createMemorySnapshotStore();
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    await store.add('u1', { ts_us: (day.getTime() - 3_600_000) * 1000, total_usd: 300 });
    const query = fakeBus();
    render(() => <BalanceFooter portfolio={mk(query, () => [A1])} store={store} />);
    await settle();
    await settle();
    const foot = document.querySelector('[data-pm-balance-footer]')!;
    expect(foot.textContent).toContain('350.50 USD');
    expect(foot.textContent).toContain('+50.50 USD');
    expect(foot.textContent).toContain('(+16.83%)');
    const today = await store.list('u1', day.getTime() * 1000);
    expect(today.map((s) => s.total_usd)).toEqual([350.5]);
  });

  it('writes nothing while the history could not be read', async () => {
    const store = createMemorySnapshotStore();
    const add = vi.spyOn(store, 'add');
    vi.spyOn(store, 'list').mockRejectedValue(new Error('idb blocked'));
    render(() => <BalanceFooter portfolio={mk(fakeBus(), () => [A1])} store={store} />);
    await settle();
    await settle();
    expect(document.querySelector('[data-pm-balance-footer]')!.textContent).toContain('350.50 USD');
    expect(add).not.toHaveBeenCalled();
  });

  it('stays hidden until a total is known', () => {
    render(() => <BalanceFooter portfolio={mk(vi.fn(() => new Promise(() => {})), () => [A1])} store={createMemorySnapshotStore()} />);
    expect(document.querySelector('[data-pm-balance-footer]')).toBeNull();
  });

  it('stores no snapshot while a price could not be read or a wallet is still out', async () => {
    const base = fakeBus();
    let futures: (() => void) | null = null;
    const query = vi.fn((name: string, input: Record<string, unknown>) => {
      if (name === 'market.ticker' && input.symbol === 'DUST/USDT') return Promise.reject(new Error('timeout'));
      if (name === 'account.balances' && input.market === 'futures') return new Promise((r) => (futures = () => r(base(name, input))));
      return base(name, input);
    });
    const store = createMemorySnapshotStore();
    render(() => <BalanceFooter portfolio={mk(query as never, () => [A1])} store={store} />);
    await settle();
    expect(await store.list('u1', 0)).toEqual([]);
    // The derivatives wallet is still out: a total, but no change for the day.
    expect(document.querySelector('[data-pm-balance-footer]')!.textContent).not.toContain('Today');
    futures!();
    await settle();
    await settle();
    // Every wallet is in, but DUST has no price: still no baseline.
    expect(document.querySelector('[data-pm-balance-footer]')!.textContent).toContain('350.00 USD');
    expect(await store.list('u1', 0)).toEqual([]);
  });
});

describe('donut', () => {
  it('splits the circle by value with a gap between slices', () => {
    const s = slices([3, 1, 0], (x) => x, 1);
    expect(s).toHaveLength(2);
    const gap = Math.PI / 180;
    expect(s[0]!.a0).toBeCloseTo(-Math.PI / 2);
    expect(s[0]!.a1 - s[0]!.a0).toBeCloseTo(((2 * Math.PI - 2 * gap) * 3) / 4);
    expect(s[1]!.a0 - s[0]!.a1).toBeCloseTo(gap);
    expect(slices([0], (x) => x)).toEqual([]);
    // Many assets: the gaps never take more than half the circle.
    const many = slices(Array.from({ length: 400 }, () => 1), (x) => x);
    expect(many.every((p) => p.a1 > p.a0)).toBe(true);
    expect(sectorPath(80, 80, 42, 72, 0, Math.PI / 2)).toMatch(/^M152\.000 80\.000 A72 72 0 0 1 /);
  });
});
