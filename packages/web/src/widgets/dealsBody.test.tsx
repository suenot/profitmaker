import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { ExchangeAccount, MyTrade } from '@profitmaker/types/contract';
import { createDocHost } from '../persist/host';
import { memoryBackend } from '../persist/backend';
import { createDeals } from '../state/deals';
import DealsBody from './deals/Deals';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const A1: ExchangeAccount = { id: 'acc-1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const T0 = Date.parse('2026-12-10T10:00:00Z') * 1000;
const H = 3_600_000_000;
const fill = (id: string, side: 'buy' | 'sell', amount: number, price: number, at: number, o: Partial<MyTrade> = {}): MyTrade => ({
  exchange: 'binance', market: 'spot', symbol: 'SOL/USDT', id, order_id: null, side, price, amount, cost: price * amount, fee: { currency: 'USDT', cost: 0.1 },
  taker_or_maker: 'taker', ts_us: (T0 + at * H) as never, ts_precision: 'ms', ...o,
});

function setup(o: { fills?: { spot?: MyTrade[]; futures?: MyTrade[] } } = {}) {
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name !== 'account.myTrades') throw new Error(name);
    return { account_id: input.account_id, trades: o.fills?.[input.market as 'spot' | 'futures'] ?? [] };
  });
  const deals = createDeals(createDocHost({ backend: memoryBackend() }));
  const portfolio = { owner: () => 'u1', accounts: () => [A1], signedIn: () => true };
  const f = fakeData();
  const { env } = envFor('deals', {}, f.data, { bus: { query } as never, portfolio: portfolio as never, deals, tz: 'utc' });
  render(() => <DealsBody {...env} />);
  return { query, deals };
}

async function settle() {
  for (let i = 0; i < 4; i++) await tick();
  flush();
}

const dealIds = () => [...document.querySelectorAll('[data-pm-deal]')].map((e) => e.textContent ?? '');

describe('Deals body', () => {
  it('starts empty, creates a deal and opens it', () => {
    const { deals } = setup();
    expect(screen.getByText('No deals yet')).toBeTruthy();
    fireEvent.click(screen.getByText('Create First Deal'));
    flush();
    expect(deals.state.deals).toHaveLength(1);
    expect(screen.getByText('Deal Details')).toBeTruthy();
    expect(screen.getByText('No trades in this deal')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Deal name'), { target: { value: 'SOL swing' } });
    flush();
    expect(deals.state.deals[0]!.name).toBe('SOL swing');
  });

  it('imports each round trip of the spot and derivatives fills as a deal, once', async () => {
    const { query, deals } = setup({
      fills: {
        spot: [fill('s1', 'buy', 10, 100, 0), fill('s2', 'sell', 10, 110, 2), fill('s3', 'buy', 5, 100, 3)],
        futures: [fill('p1', 'sell', 1, 3000, 1, { market: 'futures', symbol: 'ETH/USDT:USDT' }), fill('p2', 'buy', 1, 2900, 4, { market: 'futures', symbol: 'ETH/USDT:USDT' })],
      },
    });
    fireEvent.click(screen.getByText('Import from accounts'));
    await settle();
    expect(query.mock.calls.map(([, i]) => [i.market, i.limit])).toEqual([['spot', 200], ['futures', 200]]);
    expect(deals.state.deals.map((d) => d.fills.map((f) => f.id))).toEqual([['s1', 's2'], ['p1', 'p2'], ['s3']]);
    expect(document.querySelector('[data-pm-deals-note]')!.textContent).toContain('3 new deals');
    // SOL: 1100 - 1000 - 0.2 fees; ETH short: 3000 - 2900 - 0.2.
    const rows = dealIds();
    expect(rows.some((r) => r.includes('+99.8 USDT'))).toBe(true);
    expect(rows.some((r) => r.includes('open'))).toBe(true);
    fireEvent.click(screen.getByText('Import from accounts'));
    await settle();
    expect(deals.state.deals).toHaveLength(3);
    expect(document.querySelector('[data-pm-deals-note]')!.textContent).toBe('No new fills to import');
  });

  it('adds picked fills to a deal, removes one, and deletes a deal after a second click', async () => {
    const { deals } = setup({ fills: { spot: [fill('s1', 'buy', 10, 100, 0), fill('s2', 'sell', 10, 110, 2)] } });
    fireEvent.click(screen.getByText('Create First Deal'));
    flush();
    fireEvent.click(screen.getByText('Add Trades'));
    await settle();
    fireEvent.click(screen.getByLabelText('Pick fill s1'));
    fireEvent.click(screen.getByLabelText('Pick fill s2'));
    flush();
    fireEvent.click(screen.getByText('Add 2 trades'));
    flush();
    expect(deals.state.deals[0]!.fills.map((f) => f.id)).toEqual(['s1', 's2']);
    expect(document.querySelector('[data-pm-deal-stats]')!.textContent).toContain('+99.8 USDT');
    fireEvent.click(screen.getByLabelText('Remove fill s2'));
    flush();
    expect(deals.state.deals[0]!.fills.map((f) => f.id)).toEqual(['s1']);
    fireEvent.click(screen.getByLabelText('Back to deals'));
    flush();
    fireEvent.click(screen.getByLabelText('Delete deal New Deal'));
    flush();
    expect(deals.state.deals).toHaveLength(1);
    fireEvent.click(screen.getByText('Delete?'));
    flush();
    expect(deals.state.deals).toHaveLength(0);
  });
});
