import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import LeveragesBody from './leverages/Leverages';
import { distribution, filterMarkets, leverageText, parseLeverage, pickMissing, summarize } from './leverages/model';
import TransferBody from './transfer/Transfer';
import { amountProblem, assetOptions, parseAmount, pickWallet } from './transfer/model';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const A1: ExchangeAccount = { id: 'acc-1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const RO: ExchangeAccount = { id: 'acc-ro', exchange: 'bybit', label: 'Watch', read_only: true, access_level: 'read', shared: true };

async function settle() {
  for (let i = 0; i < 5; i++) await tick();
  flush();
}

function mount(Body: typeof TransferBody, type: string, query: ReturnType<typeof vi.fn>, accounts: ExchangeAccount[] = [A1], config: Record<string, unknown> = {}) {
  const portfolio = { owner: () => 'u1', accounts: () => accounts, signedIn: () => true, refresh: vi.fn(async () => undefined) };
  const f = fakeData();
  const r = envFor(type, config, f.data, { bus: { query } as never, portfolio: portfolio as never });
  render(() => <Body {...r.env} />);
  return { ...r, portfolio };
}

describe('Transfer body', () => {
  function bus(fail = false) {
    let spot = 100;
    let funding = 0;
    return vi.fn(async (name: string, i: Record<string, unknown>) => {
      if (name === 'account.transferWallets') return { account_id: i.account_id, exchange: 'binance', supported: true, wallets: [{ id: 'spot', label: 'Spot' }, { id: 'funding', label: 'Funding' }, { id: 'future', label: 'USDⓈ-M futures' }] };
      if (name === 'account.transferBalances') {
        const free = i.wallet === 'spot' ? spot : i.wallet === 'funding' ? funding : 0;
        return { account_id: i.account_id, wallet: i.wallet, balances: free ? [{ currency: 'BTC', free: 0.5 }, { currency: 'USDT', free }] : [] };
      }
      if (name === 'account.transfer') {
        if (fail) throw new Error('insufficient balance');
        spot -= i.amount as number;
        funding += i.amount as number;
        return { account_id: i.account_id, transfer: { id: 't1', status: 'ok', currency: i.currency, amount: i.amount, from: i.from, to: i.to, ts_us: 1 } };
      }
      throw new Error(name);
    });
  }

  it('moves an amount after a confirmation, then reads both wallets again', async () => {
    const query = bus();
    const { portfolio } = mount(TransferBody, 'transfer', query);
    await settle();
    expect((screen.getByLabelText('Asset') as HTMLSelectElement).value).toBe('USDT');
    fireEvent.input(screen.getByLabelText('Amount'), { target: { value: '25' } });
    flush();
    fireEvent.click(screen.getByText('Transfer'));
    flush();
    expect(document.querySelector('[data-pm-transfer-confirm]')!.textContent).toContain('Move 25 USDT from Spot to Funding of Paper Binance?');
    fireEvent.click(document.querySelector('[data-pm-transfer-confirm] button:last-child')!);
    await settle();
    expect(query.mock.calls.find(([n]) => n === 'account.transfer')![1]).toEqual({ account_id: 'acc-1', exchange: 'binance', currency: 'USDT', amount: 25, from: 'spot', to: 'funding' });
    expect(document.querySelector('[data-pm-transfer-result]')!.textContent).toContain('Moved 25 USDT from Spot to Funding. Transfer t1.');
    expect(screen.getByText(/Spot: 75 USDT/)).toBeTruthy();
    expect(portfolio.refresh).toHaveBeenCalled();
  });

  it('says why a transfer did not go and swaps the wallets', async () => {
    mount(TransferBody, 'transfer', bus(true));
    await settle();
    fireEvent.input(screen.getByLabelText('Amount'), { target: { value: '500' } });
    flush();
    expect((screen.getByText('Transfer') as HTMLButtonElement).closest('button')!.disabled).toBe(true);
    fireEvent.click(screen.getByText('Max'));
    flush();
    fireEvent.click(screen.getByText('Transfer'));
    flush();
    fireEvent.click(document.querySelector('[data-pm-transfer-confirm] button:last-child')!);
    await settle();
    expect(document.querySelector('[data-pm-transfer-error]')!.textContent).toBe('Not moved: insufficient balance');
    fireEvent.click(screen.getByLabelText('Swap wallets'));
    await settle();
    expect((screen.getByLabelText('From') as HTMLSelectElement).selectedIndex).toBe(1);
  });

  it('offers no transfer for an account that can only read', async () => {
    mount(TransferBody, 'transfer', bus(), [RO]);
    await settle();
    expect(screen.getByText('This account can only read: moving funds needs trade access.')).toBeTruthy();
  });

  it('pure helpers', () => {
    expect(assetOptions([{ currency: 'BTC', free: 1 }, { currency: 'USDC', free: 2 }, { currency: 'USDT', free: 3 }, { currency: 'X', free: 0 }]).map((a) => a.currency)).toEqual(['USDT', 'USDC', 'BTC']);
    expect(amountProblem(null, 1)).toBe('Enter an amount');
    expect(amountProblem(2, 1)).toBe('More than available');
    expect(amountProblem(1, 1)).toBeNull();
    expect(pickWallet('from', 'funding', { from: 'spot', to: 'funding' })).toEqual({ from: 'funding', to: 'spot' });
    expect(parseAmount('1,5')).toBe(1.5);
    expect(parseAmount('1e3')).toBeNull();
  });
});

describe('Leverages body', () => {
  function bus() {
    const set = new Map<string, number>([['BTC/USDT:USDT', 20]]);
    return vi.fn(async (name: string, i: Record<string, unknown>) => {
      if (name === 'account.leverageMarkets')
        return {
          account_id: i.account_id,
          exchange: 'binance',
          markets: [
            { symbol: 'BTC/USDT:USDT', market_type: 'swap', min_leverage: 1, max_leverage: 125 },
            { symbol: 'ETH/USDT:USDT', market_type: 'swap', min_leverage: 1, max_leverage: 100 },
          ],
        };
      if (name === 'account.leverages')
        return { account_id: i.account_id, exchange: 'binance', leverages: (i.symbols as string[]).map((symbol) => ({ symbol, leverage: set.get(symbol) ?? 10, long_leverage: null, short_leverage: null, margin_mode: 'cross', source: 'fetchLeverages' })) };
      if (name === 'account.setLeverage') {
        const results = (i.symbols as string[]).map((symbol) => {
          const target = i.leverage === 'max' ? (symbol.startsWith('BTC') ? 125 : 100) : (i.leverage as number);
          const unchanged = set.get(symbol) === target;
          set.set(symbol, target);
          return { symbol, leverage: target, success: true, unchanged, message: unchanged ? 'already' : 'ok' };
        });
        return { account_id: i.account_id, results };
      }
      throw new Error(name);
    });
  }

  it('lists the bounds and the leverage set, sets one pair, and all shown to max after a confirmation', async () => {
    const query = bus();
    mount(LeveragesBody, 'leverages', query);
    await settle();
    const row = () => document.querySelector('[data-pm-leverage-row="BTC/USDT:USDT"]')!.textContent;
    expect(row()).toContain('20×');
    expect(row()).toContain('125×');
    expect(row()).toContain('cross');
    expect(document.querySelector('[data-pm-leverage-summary]')!.textContent).toBe('2 pairs · 2 with a known leverage6–10×: 111–20×: 1');
    fireEvent.input(screen.getByLabelText('Leverage for ETH/USDT:USDT'), { target: { value: '5' } });
    flush();
    fireEvent.click(document.querySelector('[data-pm-leverage-row="ETH/USDT:USDT"] button')!);
    await settle();
    expect(query.mock.calls.find(([n]) => n === 'account.setLeverage')![1]).toMatchObject({ symbols: ['ETH/USDT:USDT'], leverage: 5 });
    expect(document.querySelector('[data-pm-leverage-row="ETH/USDT:USDT"]')!.textContent).toContain('5×');
    fireEvent.click(screen.getByText('Set all to max'));
    flush();
    expect(document.querySelector('[data-pm-leverage-confirm]')!.textContent).toContain('Set 2 pairs to their max on Paper Binance?');
    fireEvent.click(screen.getByText('Apply'));
    await settle();
    expect(document.querySelector('[data-pm-leverage-results]')!.textContent).toBe('2 set, 0 already there');
    expect(row()).toContain('125×');
  });

  it('hides the write controls for an account that can only read', async () => {
    mount(LeveragesBody, 'leverages', bus(), [RO]);
    await settle();
    expect(screen.getByText('This account can only read: setting leverage needs trade access.')).toBeTruthy();
    expect(screen.queryByText('Set all to max')).toBeNull();
  });

  it('pure helpers', () => {
    expect(pickMissing(['A', 'B', 'A', 'C', 'D'], new Set(['B']), new Set(['C']), 5)).toEqual(['A', 'D']);
    expect(filterMarkets([{ symbol: 'BTC/USDT:USDT', market_type: 'swap', min_leverage: 1, max_leverage: 125 }], 'eth')).toEqual([]);
    expect(leverageText({ symbol: 'X', leverage: null, long_leverage: 10, short_leverage: 5, margin_mode: null, source: 'fetchLeverage' })).toBe('L 10× / S 5×');
    expect(parseLeverage('0.5')).toBeNull();
    const s = (leverage: number) => ({ symbol: 'X', leverage, long_leverage: null, short_leverage: null, margin_mode: null, source: 'fetchLeverages' as const });
    expect(distribution([s(1), s(5.5), s(10), s(125)]).map((b) => [b.label, b.count])).toEqual([['1×', 1], ['2–5×', 1], ['6–10×', 1], ['50×+', 1]]);
    expect(summarize([{ symbol: 'A', leverage: 5, success: true, unchanged: true, message: '' }, { symbol: 'B', leverage: 5, success: false, unchanged: false, message: 'x' }])).toMatchObject({ set: 0, unchanged: 1 });
  });
});
