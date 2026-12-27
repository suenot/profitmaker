import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush, onSettled } from 'solid-js';
import type { Candle, NewsItem, RuntimeInfo } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import Chart from './chart/Chart';
import ChartSettings from './chart/ChartSettings';
import type { ChartEngineProps } from './chart/engine';
import { envFor, fakeData } from './testing';

const H_US = 3_600_000_000;
const T0 = Date.UTC(2026, 11, 18, 0) * 1000;
const candle = (i: number): Candle => ({ ts_us: (T0 + i * H_US) as Candle['ts_us'], open: 1, high: 2, low: 1, close: 2, volume: 1 });

// An engine that draws nothing: candle i is at 50 + 30·i px, the pane ends at 200 px.
const engine = vi.hoisted(() => ({ props: null as unknown, shift: 0 }));
vi.mock('./chart/NightVisionChart', () => ({
  default: (p: ChartEngineProps) => {
    engine.props = p;
    onSettled(() => {
      p.exposeView(() => [T0 / 1000, (T0 + 9 * H_US) / 1000]);
      p.exposeProjection(() => ({ x: (i) => 50 + 30 * i + engine.shift, step: 30, left: 0, right: 400, bottom: 200 }));
      p.onViewChange();
      return () => {
        p.exposeView(null);
        p.exposeProjection(null);
      };
    });
    return <div data-testid="engine" />;
  },
}));

const item = (id: string, hour: number, over: Partial<NewsItem> = {}): NewsItem =>
  ({ id, ts_us: T0 + hour * H_US, first_seen_us: T0 + hour * H_US, source: 'demo', kind: 'media', lang: 'en', title: `Title ${id}`, url: `https://example.com/${id}`, coins: ['BTC'], ...over }) as NewsItem;

// Chart loads the marks lazily; evaluate the module once up front so the first
// assertion does not race its import under a loaded test runner.
beforeAll(async () => {
  await import('./chart/NewsMarks');
});

beforeEach(() => {
  engine.shift = 0;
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

function mount(items: NewsItem[], config: Record<string, unknown> = { news: true }) {
  const query = vi.fn(async (_n: string, _q: unknown) => ({ items, next: null }));
  const f = fakeData();
  const { env } = envFor('chart', config, f.data, { bus: { query } as unknown as Partial<Bus> });
  f.setCandles(Array.from({ length: 10 }, (_, i) => candle(i)));
  render(() => <Chart {...env} />);
  return { query };
}
/** The marks load on first use: waits until they are drawn. */
const drawn = () =>
  vi.waitFor(() => {
    flush();
    expect(marks().length).toBeGreaterThan(0);
  });
const marks = () => [...document.querySelectorAll<HTMLElement>('[data-pm-mark]')];
const buttons = () => marks().map((m) => m.querySelector('button')!);

describe('news marks on the chart', () => {
  it('are off until switched on', async () => {
    const { query } = mount([item('a', 2)], {});
    await settle();
    expect(query).not.toHaveBeenCalled();
    expect(document.querySelector('[data-pm-marks]')).toBeNull();
  });

  it('stand at the candle of the headline and join within one candle', async () => {
    const { query } = mount([item('d', 30), item('c', 5.9), item('b', 5.2), item('a', 2.5)]);
    await drawn();
    await settle();
    expect(query).toHaveBeenCalledWith('news.search', { coin: 'BTC', limit: 500 });
    // d is after the last candle.
    expect(marks().map((m) => [m.style.left, m.style.top])).toEqual([['110px', '200px'], ['200px', '200px']]);
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual(['Headline at 02:30, Dec 18, 2026', '2 headlines, the latest at 05:54, Dec 18, 2026']);
    expect(buttons()[1]!.textContent).toBe('2');
  });

  it('move with the chart and leave with it', async () => {
    mount([item('b', 5), item('a', 0)]);
    await drawn();
    await settle();
    const kept = marks()[1];
    engine.shift = -60;
    (engine.props as ChartEngineProps).onViewChange();
    await settle();
    expect(marks()).toHaveLength(1);
    expect(marks()[0]).toBe(kept);
    expect(marks()[0]!.style.left).toBe('140px');
  });

  it('open a card with links on focus, go on with arrows, close with Escape', async () => {
    mount([item('b', 5), item('a', 2)]);
    await drawn();
    await settle();
    // Tab stops at the newest mark only.
    expect(buttons().map((b) => b.tabIndex)).toEqual([-1, 0]);
    buttons()[1]!.focus();
    await settle();
    expect((screen.getByRole('link', { name: 'Title b' }) as HTMLAnchorElement).href).toBe('https://example.com/b');
    fireEvent.keyDown(buttons()[1]!, { key: 'ArrowLeft' });
    await settle();
    expect(document.activeElement).toBe(buttons()[0]);
    expect(screen.queryByRole('link', { name: 'Title b' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Title a' })).toBeTruthy();
    fireEvent.keyDown(buttons()[0]!, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('link')).toBeNull();
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it('close when something else is pressed', async () => {
    mount([item('a', 2)]);
    await drawn();
    await settle();
    fireEvent.click(buttons()[0]!);
    await settle();
    expect(screen.getByRole('link', { name: 'Title a' })).toBeTruthy();
    fireEvent(screen.getByTestId('engine'), new Event('pointerdown', { bubbles: true }));
    await settle();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('the News switch of the chart', () => {
  it('is saved, and absent on a server without news', async () => {
    const { env, writes } = envFor('chart', {}, fakeData().data);
    const { unmount } = render(() => <ChartSettings {...env} />);
    await settle();
    fireEvent.click(screen.getByRole('switch', { name: 'News' }));
    expect(writes).toEqual([{ news: true }]);
    unmount();
    env.system.runtime = () => ({ features: { news: false } }) as unknown as RuntimeInfo;
    render(() => <ChartSettings {...env} />);
    await settle();
    expect(screen.queryByRole('switch', { name: 'News' })).toBeNull();
  });
});
