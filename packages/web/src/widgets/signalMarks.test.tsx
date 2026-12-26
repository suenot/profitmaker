import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush, onSettled } from 'solid-js';
import type { Candle, RuntimeInfo, Signal } from '@profitmaker/types/contract';
import { ApiError } from '../server/http';
import type { Bus } from '../sync/bus';
import Chart from './chart/Chart';
import ChartSettings from './chart/ChartSettings';
import type { ChartEngineProps } from './chart/engine';
import { envFor, fakeData } from './testing';

const H_US = 3_600_000_000;
/** Candles of an hour from 16:00 UTC; the US close is at 21:00. */
const T0 = Date.UTC(2026, 11, 17, 16) * 1000;
const candle = (i: number): Candle => ({ ts_us: (T0 + i * H_US) as Candle['ts_us'], open: 1, high: 2, low: 1, close: 2, volume: 1 });

// An engine that draws nothing: candle i is at 50 + 30·i px, the pane ends at 200 px.
vi.mock('./chart/NightVisionChart', () => ({
  default: (p: ChartEngineProps) => {
    onSettled(() => {
      p.exposeView(() => [T0 / 1000, (T0 + 9 * H_US) / 1000]);
      p.exposeProjection(() => ({ x: (i) => 50 + 30 * i, step: 30, left: 0, right: 400, bottom: 200 }));
      p.onViewChange();
    });
    return <div data-testid="engine" />;
  },
}));

const at = (hour: number) => T0 + hour * H_US;
const rule = (id: string, state: 'confirmed' | 'invalidated', hour: number, detail: string | null = null): Signal =>
  ({ id, title: `Rule ${id}`, symbol: 'SPY', interval: '1D', state, reasons: [], session: '2026-12-17', ts_us: at(hour), since: '2026-12-17', detail, events: [{ session: '2026-12-17', ts_us: at(hour), state, detail }] }) as unknown as Signal;

// Chart loads the marks lazily; evaluate the modules once up front so the first
// assertion does not race their imports under a loaded test runner.
beforeAll(async () => {
  await import('./chart/SignalMarks');
  await import('./chart/NewsMarks');
});

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
  vi.stubGlobal('cancelAnimationFrame', (t: ReturnType<typeof setTimeout>) => clearTimeout(t));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    flush();
    await new Promise((r) => setTimeout(r, 0));
  }
  flush();
}

const runtime = () => ({ features: { news: true, signals: true } }) as unknown as RuntimeInfo;
function mount(signals: Signal[] | ApiError, config: Record<string, unknown> = { signals: true }, pair = 'SPY/USDT:USDT') {
  const query = vi.fn(async (name: string, _q: unknown) => {
    if (name === 'news.search') return { items: [{ id: 'n', ts_us: at(5), first_seen_us: at(5), source: 'demo', kind: 'media', lang: 'en', title: 'Headline', url: 'https://example.com/n', coins: ['SPY'] }], next: null };
    if (signals instanceof ApiError) throw signals;
    return { signals, from: '2025-11-12', validated_on: 'synthetic' };
  });
  const f = fakeData();
  const { env } = envFor('chart', config, f.data, { bus: { query } as unknown as Partial<Bus>, group: { trading_pair: pair } });
  env.system.runtime = runtime;
  f.setCandles(Array.from({ length: 10 }, (_, i) => candle(i)));
  render(() => <Chart {...env} />);
  return { query };
}
const layer = (name: string) => document.querySelector<HTMLElement>(`[data-pm-marks][aria-label^="${name}"]`);
const marks = (name = 'Signals') => [...(layer(name)?.querySelectorAll<HTMLElement>('[data-pm-mark]') ?? [])];
/** The marks load on first use: waits until they are drawn. */
const drawn = (name = 'Signals') =>
  vi.waitFor(() => {
    flush();
    expect(marks(name).length).toBeGreaterThan(0);
  });

describe('signal marks on the chart', () => {
  it('are off until switched on, and ask nothing for a pair without a ticker', async () => {
    const off = mount([rule('a', 'confirmed', 5)], {});
    await settle();
    expect(off.query).not.toHaveBeenCalled();
    cleanup();
    const coin = mount([rule('a', 'confirmed', 5)], { signals: true }, 'SPX/USDT');
    await settle();
    expect(coin.query).not.toHaveBeenCalled();
  });

  it('stand at the candle that opens at the close, with a card about the rules', async () => {
    const { query } = mount([{ ...rule('a', 'confirmed', 5, 'Buy above 600'), test: { verdict: 'not_passed', trades: 512, net_bp: 12, chance_bp: 15 } }, rule('b', 'invalidated', 5)]);
    await drawn();
    await settle();
    expect(query).toHaveBeenCalledWith('signals.list', { symbol: 'SPY', days: 400 });
    expect(marks().map((m) => m.style.left)).toEqual(['200px']);
    const button = marks()[0]!.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('2 signals, the latest on Dec 17, 2026');
    expect(button.style.bottom).toBe('2px');
    button.focus();
    await settle();
    const card = document.querySelector('[data-pm-mark-card]')!;
    expect([...card.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Confirmed on Dec 17, 2026Rule aBuy above 600No better than chance in a test', 'Cancelled on Dec 17, 2026Rule b']);
  });

  it('name a lone signal', async () => {
    mount([rule('a', 'invalidated', 5)]);
    await drawn();
    await settle();
    expect(screen.getByRole('button', { name: 'Rule a: cancelled on Dec 17, 2026' })).toBeTruthy();
  });

  it('stand above the news when both are on', async () => {
    mount([rule('a', 'confirmed', 5)], { signals: true, news: true });
    await drawn();
    await drawn('News');
    await settle();
    expect(marks()[0]!.querySelector('button')!.style.bottom).toBe('24px');
    expect(marks('News')[0]!.querySelector('button')!.style.bottom).toBe('2px');
  });

  it('say why there are none', async () => {
    const { query } = mount(new ApiError('TIMEOUT', 'late', 504, true));
    await vi.waitFor(() => {
      flush();
      expect(screen.getByRole('status').textContent).toContain('Signals did not load');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(query).toHaveBeenCalledTimes(2);
    cleanup();
    mount(new ApiError('FORBIDDEN', 'no', 403, false));
    await vi.waitFor(() => {
      flush();
      expect(screen.getByRole('status').textContent).toBe('Your account has no access to signals');
    });
  });
});

describe('the Signals switch of the chart', () => {
  it('is there for a pair with a ticker, on a server with signals', async () => {
    const show = async (pair: string, info: RuntimeInfo | null) => {
      const { env, writes } = envFor('chart', {}, fakeData().data, { group: { trading_pair: pair } });
      env.system.runtime = () => info;
      render(() => <ChartSettings {...env} />);
      await settle();
      return writes;
    };
    const found = () => screen.queryByRole('switch', { name: 'Signals' });
    const writes = await show('SPY/USDT:USDT', runtime());
    expect(document.body.textContent).toContain('Days a rule on SPY was confirmed or cancelled, at the US close');
    fireEvent.click(found()!);
    expect(writes).toEqual([{ signals: true }]);
    cleanup();
    await show('BTC/USDT', runtime());
    expect(found()).toBeNull();
    cleanup();
    await show('SPY/USDT:USDT', { features: { news: false } } as unknown as RuntimeInfo);
    expect(found()).toBeNull();
    expect(screen.queryByText('Marks')).toBeNull();
  });
});
