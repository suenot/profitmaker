import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { FuturesStats as Stats } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import FuturesStats from './futures/FuturesStats';
import { envFor, fakeData, tick } from './testing';

const NOW_MS = Date.UTC(2026, 11, 16, 10, 0, 0);
const H_US = 3_600_000_000;

const swap = {
  exchange: 'binance',
  market: 'futures',
  symbol: 'BTC/USDT:USDT',
  requested_symbol: 'BTC/USDT',
  kind: 'swap',
  base: 'BTC',
  quote: 'USDT',
  linear: true,
  contract_size: 1,
  mark_price: 100_000,
  index_price: 99_950,
  change_24h_pct: -2.29,
  volume_24h_quote: 17_666_697_015,
  funding_rate: 0.0001,
  funding_interval_hours: 8,
  next_funding_ts_us: NOW_MS * 1000 + 5 * H_US + 27 * 60_000_000 + 3_000_000,
  open_interest: 110_361.579,
  open_interest_value: 4_913_396_304,
  ts_us: NOW_MS * 1000,
  ts_precision: 'ms',
  unsupported: [],
  failed: [],
} as unknown as Stats;

function mount(answer: () => Promise<unknown>, opts: { instrument?: boolean; tz?: string } = {}) {
  const query = vi.fn((_name: string, _input: unknown) => answer());
  const { env } = envFor('futuresStats', {}, fakeData().data, { bus: { query } as unknown as Partial<Bus>, ...opts });
  render(() => <FuturesStats {...env} />);
  return query;
}

async function settle() {
  flush();
  await tick();
  flush();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('FuturesStats body', () => {
  it('shows funding, countdown, open interest and basis of the perpetual', async () => {
    const query = mount(() => Promise.resolve(swap));
    await settle();
    expect(query).toHaveBeenCalledWith('market.futuresStats', { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' });
    const text = document.body.textContent ?? '';
    expect(text).toContain('BTC/USDT:USDT');
    expect(text).toContain('Perpetual · binance');
    expect(text).toContain('100,000.00');
    expect(text).toContain('+0.0100%');
    expect(text).toContain('every 8h · +10.95% a year');
    expect(text).toContain('05:27:03');
    expect(text).toContain('4.91B USDT');
    expect(text).toContain('110.36K BTC');
    expect(text).toContain('basis +0.050%');
    expect(text).toContain('−2.29%');
    expect(text).toContain('Positive funding: longs pay shorts.');
    expect(text).toContain('updated just now');
    // Signs take the terminal price colors.
    expect(document.querySelector('.pm-down-text')?.textContent).toBe('−2.29%');
  });

  it('shows expiry in the terminal zone instead of funding for a dated future', async () => {
    mount(
      () =>
        Promise.resolve({
          ...swap,
          symbol: 'BTC/USDT:USDT-261226',
          kind: 'future',
          funding_rate: undefined,
          next_funding_ts_us: undefined,
          expiry_ts_us: Date.UTC(2026, 11, 26, 22, 0, 0) * 1000,
        }),
      { tz: 'utc+3' },
    );
    await settle();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Dated future');
    expect(text).toContain('Dec 27, 2026');
    expect(text).toContain('in 10d 12h · no funding');
    expect(text).not.toContain('Next funding');
  });

  it('gives the next funding time in the terminal zone without a predicted rate', async () => {
    mount(() => Promise.resolve({ ...swap, predicted_funding_rate: undefined, next_funding_ts_us: Date.UTC(2026, 11, 16, 16, 0, 0) * 1000 }), { tz: 'utc+3' });
    await settle();
    expect(document.body.textContent).toContain('at 19:00');
  });

  it('says what the exchange does not offer', async () => {
    mount(() => Promise.resolve({ ...swap, open_interest: undefined, open_interest_value: undefined, unsupported: ['open_interest'] }));
    await settle();
    expect(document.body.textContent).toContain('Not offered by binance');
  });

  it('shows the server reason when the pair has no derivatives market', async () => {
    mount(() => Promise.reject(new Error('binance has no perpetual or futures market for FOO/BAR')));
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('binance has no perpetual or futures market for FOO/BAR');
  });

  it('asks for a pair when the group has none', async () => {
    const query = mount(() => Promise.resolve(swap), { instrument: false });
    await settle();
    expect(document.body.textContent).toContain('Choose an exchange and a pair in the group.');
    expect(query).not.toHaveBeenCalled();
  });

  it('refreshes on the button, which waits while a request is out', async () => {
    let release: (v: unknown) => void = () => {};
    let n = 0;
    const query = mount(() => {
      n++;
      return n === 1 ? Promise.resolve(swap) : new Promise((r) => (release = r));
    });
    await settle();
    const button = document.querySelector('button[title="Refresh now"]') as HTMLButtonElement;
    fireEvent.click(button);
    await settle();
    expect(query).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('Loading');
    release({ ...swap, mark_price: 101_000 });
    await settle();
    expect(button.disabled).toBe(false);
    expect(document.body.textContent).toContain('101,000.00');
  });
});
