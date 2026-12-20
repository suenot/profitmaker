import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import { createPortfolio } from '../portfolio/service';
import { createMemorySnapshotStore } from '../portfolio/snapshots';
import { BalanceFooter } from '../shell/BalanceFooter';
import PortfolioBody from './portfolio/Portfolio';
import PortfolioSettings from './portfolio/PortfolioSettings';
import { sectorPath, slices } from './portfolio/donut';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const A1: ExchangeAccount = { id: 'a1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const bal = (rows: [string, number][]) => ({ account_id: 'a1', exchange: 'binance', wallet: null, ts_us: 1, ts_precision: 'ms', balances: rows.map(([currency, total]) => ({ currency, free: total, used: 0, total })) });

function fakeBus(o: { spot?: [string, number][]; futures?: [string, number][] | Error; spotFails?: boolean } = {}) {
  return vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'account.balances') {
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

function setup(o: { accounts?: ExchangeAccount[]; signedIn?: boolean; config?: Record<string, unknown>; bus?: ReturnType<typeof fakeBus> } = {}) {
  const query = o.bus ?? fakeBus();
  const f = fakeData();
  const { env, writes } = envFor('portfolio', o.config ?? {}, f.data);
  const [accounts, setAccounts] = createSignal<readonly ExchangeAccount[]>(o.accounts ?? [A1]);
  render(() => {
    const portfolio = createPortfolio({ bus: { query } as never, accounts, signedIn: () => o.signedIn ?? true });
    return <PortfolioBody {...env} portfolio={portfolio} />;
  });
  return { query, writes, setAccounts };
}

const reads = (q: ReturnType<typeof fakeBus>) => q.mock.calls.filter(([n]) => n === 'account.balances').map(([, i]) => (i as { market: string }).market);

describe('Balance body', () => {
  it('asks to sign in, then for an account', async () => {
    setup({ signedIn: false });
    expect(screen.getByText('Not signed in')).toBeTruthy();
    cleanup();
    setup({ accounts: [] });
    expect(screen.getByText('No exchange accounts')).toBeTruthy();
  });

  it('reads the spot and derivatives wallets and values them in USD', async () => {
    const { query } = setup();
    await settle();
    expect(reads(query).sort()).toEqual(['futures', 'spot']);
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
    expect(reads(query)).toHaveLength(4);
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
    render(() => {
      const portfolio = createPortfolio({ bus: { query } as never, accounts: () => [A1], signedIn: () => true });
      return <BalanceFooter portfolio={portfolio} userId={() => 'u1'} store={store} />;
    });
    await settle();
    await settle();
    const foot = document.querySelector('[data-pm-balance-footer]')!;
    expect(foot.textContent).toContain('350.50 USD');
    expect(foot.textContent).toContain('+50.50 USD');
    expect(foot.textContent).toContain('(+16.83%)');
    const today = await store.list('u1', day.getTime() * 1000);
    expect(today.map((s) => s.total_usd)).toEqual([350.5]);
  });

  it('stays hidden until a total is known', () => {
    render(() => {
      const portfolio = createPortfolio({ bus: { query: vi.fn(() => new Promise(() => {})) } as never, accounts: () => [A1], signedIn: () => true });
      return <BalanceFooter portfolio={portfolio} userId={() => 'u1'} store={createMemorySnapshotStore()} />;
    });
    expect(document.querySelector('[data-pm-balance-footer]')).toBeNull();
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
    expect(sectorPath(80, 80, 42, 72, 0, Math.PI / 2)).toMatch(/^M152\.000 80\.000 A72 72 0 0 1 /);
  });
});
