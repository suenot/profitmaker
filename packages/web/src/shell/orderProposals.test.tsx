import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { ProposalView } from '../sync/bus';
import { ApiError } from '../server/http';
import { OrderProposals } from './OrderProposals';

afterEach(cleanup);

const P: ProposalView = {
  proposal_id: 'p1',
  status: 'pending',
  expires_ts_us: (Date.now() + 600_000) * 1000,
  note: 'Breakout retest on the 1h chart',
  order: { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 88000, time_in_force: 'GTC' },
};

function fakeBus(query: (name: string, input: unknown) => Promise<unknown>, sandbox = false) {
  const [list, setList] = createSignal<readonly ProposalView[]>([P]);
  return {
    bus: {
      proposals: list,
      dismissProposal: (id: string) => setList((l) => l.filter((x) => x.proposal_id !== id)),
      holdProposal: () => undefined,
      accounts: () => [{ id: 'a1', label: 'Paper Binance', ...(sandbox ? { sandbox: true } : {}) }],
      query,
    } as never,
    list,
    settle: (status: string) => setList((l) => l.map((x) => ({ ...x, status }))),
  };
}

describe('order proposals', () => {
  it('shows the order with the agent note and places it on Confirm', async () => {
    const query = vi.fn(async () => ({ proposal_id: 'p1', status: 'placed', order: { id: 'o-9' }, message: null, expires_ts_us: 0 }));
    const { bus } = fakeBus(query);
    render(() => <OrderProposals bus={bus} />);
    const card = document.querySelector('[data-pm-proposal="p1"]')!;
    expect(card.textContent).toContain('BUY0.01BTC/USDTlimit at 88000 · GTC');
    expect(card.textContent).toContain('Paper Binance · binance · spot');
    expect(card.textContent).toContain('Breakout retest on the 1h chart');
    fireEvent.click(screen.getByText('Confirm and place'));
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(query).toHaveBeenCalledWith('orders.confirmProposal', { proposal_id: 'p1' });
    expect(card.textContent).toContain('Placed: order o-9.');
  });

  it('names the leverage the order goes out with', () => {
    const bus = { proposals: () => [{ ...P, order: { ...P.order, market: 'futures', leverage: 20 } }], accounts: () => [], holdProposal: () => undefined, dismissProposal: () => undefined, query: vi.fn() } as never;
    render(() => <OrderProposals bus={bus} />);
    expect(document.querySelector('[data-pm-proposal="p1"]')!.textContent).toContain('88000 · GTC · 20x');
  });

  it('keeps the answer when the server announces the end of the proposal first', async () => {
    const { bus, list, settle } = fakeBus(async () => {
      // As the page gets it: proposal_settled over the stream, then the answer of the command.
      settle('failed');
      flush();
      return { status: 'failed', message: 'no such account' };
    });
    render(() => <OrderProposals bus={bus} />);
    fireEvent.click(screen.getByText('Confirm and place'));
    await new Promise((r) => setTimeout(r, 0));
    flush();
    expect(list()[0]!.status).toBe('failed');
    expect(document.body.textContent).toContain('no such account');
    expect(screen.queryByText('Confirm and place')).toBeNull();
    // The column opens or closes meanwhile: the card is made anew and must not offer the order again.
    cleanup();
    render(() => <OrderProposals bus={bus} />);
    expect(screen.queryByText('Confirm and place')).toBeNull();
    expect(document.body.textContent).toContain('already answered');
    fireEvent.click(screen.getByText('Close'));
    await vi.waitFor(() => {
      flush();
      expect(list()).toHaveLength(0);
    });
  });

  it('rejects, and shows the exchange refusal of a confirmed order', async () => {
    const query = vi.fn(async (name: string) => (name === 'orders.rejectProposal' ? { status: 'rejected' } : { status: 'failed', message: 'insufficient balance' }));
    const { bus, list } = fakeBus(query);
    render(() => <OrderProposals bus={bus} />);
    fireEvent.click(screen.getByText('Confirm and place'));
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(document.body.textContent).toContain('insufficient balance');
    // Settled as failed: only Close is left.
    expect(screen.queryByText('Confirm and place')).toBeNull();
    fireEvent.click(screen.getByText('Close'));
    await vi.waitFor(() => {
      flush();
      expect(list()).toEqual([]);
    });
  });

  it('rejects', async () => {
    const { bus, list } = fakeBus(vi.fn(async () => ({ status: 'rejected' })));
    render(() => <OrderProposals bus={bus} />);
    fireEvent.click(screen.getByText('Reject'));
    await vi.waitFor(() => {
      flush();
      expect(list()).toEqual([]);
    });
  });

  it('says a page without trade access cannot place it', async () => {
    const query = vi.fn(async () => {
      throw new ApiError('FORBIDDEN', 'orders.confirmProposal needs trade access', 403, false);
    });
    const { bus, list } = fakeBus(query);
    render(() => <OrderProposals bus={bus} />);
    fireEvent.click(screen.getByText('Confirm and place'));
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(document.body.textContent).toContain('This page cannot trade: placing an order needs a sign-in in the terminal.');
    expect(list()).toHaveLength(1);
  });

  it('drops the card when the owner rejects it', async () => {
    const { bus, list } = fakeBus(vi.fn(async () => ({ status: 'rejected' })));
    render(() => <OrderProposals bus={bus} />);
    fireEvent.click(screen.getByText('Reject'));
    await vi.waitFor(() => {
      flush();
      expect(list()).toEqual([]);
    });
  });

  it('shows a Sandbox mark on proposals for sandbox accounts only (#505)', () => {
    const live = fakeBus(vi.fn());
    render(() => <OrderProposals bus={live.bus} />);
    expect(document.querySelector('[data-pm-sandbox]')).toBeNull();
    cleanup();

    const sandbox = fakeBus(vi.fn(), true);
    render(() => <OrderProposals bus={sandbox.bus} />);
    expect(document.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');
  });

  it('shows margin mode and loan on its own line, and flags borrowing proposals in the title and confirm button (#495)', async () => {
    // Spot proposal has no margin line and keeps standard title & confirm button.
    const spotBus = fakeBus(vi.fn());
    render(() => <OrderProposals bus={spotBus.bus} />);
    expect(document.querySelector('[data-pm-proposal-margin]')).toBeNull();
    expect(document.querySelector('[data-pm-proposal-title]')?.textContent).toBe('An agent proposes an order');
    expect(screen.getByText('Confirm and place')).toBeTruthy();
    cleanup();

    // Margin proposal with No loan: shows own line, keeps standard title & confirm button.
    const noLoanBus = {
      proposals: () => [{ ...P, order: { ...P.order, market: 'margin', margin_mode: 'cross' as const, loan: 'none' as const } }],
      accounts: () => [{ id: 'a1', label: 'Margin Binance' }],
      holdProposal: () => undefined,
      dismissProposal: () => undefined,
      query: vi.fn(),
    } as never;
    render(() => <OrderProposals bus={noLoanBus} />);
    expect(document.querySelector('[data-pm-proposal-margin]')?.textContent).toContain('Cross margin');
    expect(document.querySelector('[data-pm-proposal-margin]')?.textContent).toContain('No loan');
    expect(document.querySelector('[data-pm-proposal-title]')?.textContent).toBe('An agent proposes an order');
    expect(screen.getByText('Confirm and place')).toBeTruthy();
    cleanup();

    // Margin proposal with Repay debt: shows own line, keeps standard title & confirm button.
    const repayBus = {
      proposals: () => [{ ...P, order: { ...P.order, market: 'margin', margin_mode: 'cross' as const, loan: 'repay' as const } }],
      accounts: () => [{ id: 'a1', label: 'Margin Binance' }],
      holdProposal: () => undefined,
      dismissProposal: () => undefined,
      query: vi.fn(),
    } as never;
    render(() => <OrderProposals bus={repayBus} />);
    expect(document.querySelector('[data-pm-proposal-margin]')?.textContent).toContain('Cross margin');
    expect(document.querySelector('[data-pm-proposal-margin]')?.textContent).toContain('Repay debt');
    expect(document.querySelector('[data-pm-proposal-title]')?.textContent).toBe('An agent proposes an order');
    expect(screen.getByText('Confirm and place')).toBeTruthy();
    cleanup();

    // Margin proposal that borrows: says so in the title, on its own margin line, and on the confirm button.
    const query = vi.fn(async () => ({ proposal_id: 'p1', status: 'placed', order: { id: 'o-borrow' }, message: null, expires_ts_us: 0 }));
    const borrowBus = {
      proposals: () => [{ ...P, order: { ...P.order, market: 'margin', margin_mode: 'cross' as const, loan: 'borrow' as const } }],
      accounts: () => [{ id: 'a1', label: 'Margin Binance' }],
      holdProposal: () => undefined,
      dismissProposal: () => undefined,
      query,
    } as never;
    render(() => <OrderProposals bus={borrowBus} />);
    const marginLine = document.querySelector('[data-pm-proposal-margin]')!;
    expect(marginLine.textContent).toContain('Cross margin');
    expect(marginLine.textContent).toContain('Borrow what is missing');
    expect(document.querySelector('[data-pm-proposal-title]')?.textContent).toMatch(/borrow/i);
    const confirmBtn = screen.getByRole('button', { name: /confirm.*borrow/i });
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn);
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(query).toHaveBeenCalledWith('orders.confirmProposal', { proposal_id: 'p1' });
  });
});
