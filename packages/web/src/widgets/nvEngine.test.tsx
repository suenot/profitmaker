import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { Candle } from '@profitmaker/types/contract';
import type { Projection, ReadView } from './chart/engine';
import type { IndicatorId, NvPane } from './chart/indicators';

// NightVision draws on canvas, which jsdom has not: a stand-in records what the engine gives it.
const nv = vi.hoisted(() => ({ instances: [] as Array<{ dataSets: unknown[]; updates: string[]; drawn: number[]; range: [number, number]; layout: unknown; data: { panes?: unknown[] } }> }));
vi.mock('night-vision', () => ({
  NightVision: class {
    dataSets: unknown[] = [];
    updates: string[] = [];
    range: [number, number] = [0, 0];
    layout: unknown = null;
    /** The width each update was drawn at: a size set on the component counts only after a microtask. */
    drawn: number[] = [];
    private applied = 0;
    comp = {
      $set: (size: { width: number; height: number }) => {
        Object.assign(this, size);
        queueMicrotask(() => (this.applied = this.width));
      },
    };
    width: number;
    height: number;
    events = { on() {}, off() {} };
    private current: { panes?: unknown[] } = {};
    constructor(_id: string, props: { width: number; height: number }) {
      this.width = this.applied = props.width;
      this.height = props.height;
      nv.instances.push(this);
    }
    get data() {
      return this.current;
    }
    set data(v: { panes?: unknown[] }) {
      this.current = v;
      this.dataSets.push(v);
    }
    update(type = 'layout') {
      this.updates.push(type);
      this.drawn.push(this.applied);
    }
    destroy() {}
  },
}));
vi.mock('./chart/palette', async (orig) => ({
  ...(await orig<typeof import('./chart/palette')>()),
  readPalette: () => ({ back: '#000000', grid: '#111111', text: '#888888', textStrong: '#ffffff', border: '#222222', up: '#00ff00', down: '#ff0000' }),
}));

import NightVisionChart from './chart/NightVisionChart';

beforeEach(() => {
  nv.instances.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const candle = (i: number): Candle => ({ ts_us: (1_766_000_000_000_000 + i * 3_600_000_000) as Candle['ts_us'], open: 1, high: 2, low: 1, close: 2, volume: 1 });
const settle = async () => {
  flush();
  await new Promise((r) => setTimeout(r, 0));
  flush();
};

it('hands NightVision its data once there are two candles, then changes the rows in place', async () => {
  const [candles, setCandles] = createSignal<readonly Candle[]>([]);
  const [indicators, setIndicators] = createSignal<readonly IndicatorId[]>([]);
  let view: ReadView | null = null;
  let project: (() => Projection | null) | null = null;
  const onViewChange = vi.fn();
  const { unmount } = render(() => (
    <NightVisionChart
      candles={candles}
      indicators={indicators}
      title="BTC/USDT (Binance:Spot)"
      tz="utc"
      onNeedEarlier={() => {}}
      exposeView={(read) => (view = read)}
      exposeProjection={(read) => (project = read)}
      onViewChange={onViewChange}
    />
  ));
  await settle();
  const chart = nv.instances[0]!;
  expect(nv.instances).toHaveLength(1);
  // The stream's open candle alone: NightVision would pick an empty first view and keep it.
  setCandles([candle(5)]);
  await settle();
  expect(chart.dataSets).toHaveLength(0);
  setCandles([candle(4), candle(5)]);
  await settle();
  expect(chart.dataSets).toHaveLength(1);
  const panes = chart.data.panes as NvPane[];
  const rows = panes[0]!.overlays[0]!.data;
  expect(panes[0]!.overlays[0]).toMatchObject({ name: 'BTC/USDT (Binance:Spot)', type: 'Candles', main: true });
  expect(rows).toHaveLength(2);
  setCandles([candle(4), candle(5), candle(6)]);
  await settle();
  expect(chart.dataSets).toHaveLength(1);
  expect(rows).toHaveLength(3);
  expect(chart.updates.at(-1)).toBe('data');
  setIndicators(['rsi']);
  await settle();
  expect(chart.dataSets).toHaveLength(2);
  expect((chart.data.panes as NvPane[]).map((p) => p.overlays.map((o) => o.type))).toEqual([['Candles'], ['Range']]);
  // The view spans past the last candle: only the candles in it count.
  const openMs = (i: number) => candle(i).ts_us / 1000;
  chart.range = [openMs(5) - 1000, openMs(9)];
  expect((view as ReadView | null)?.()).toEqual([openMs(5), openMs(6)]);
  // Where candles are, for the marks: told after each change, and unknown until the chart is laid out.
  const read = () => (project as (() => Projection | null) | null)?.() ?? null;
  expect(onViewChange).toHaveBeenCalledTimes(3);
  expect(read()).toBeNull();
  chart.layout = { main: { time2x: (ms: number) => (ms - openMs(4)) / 360_000, pxStep: 10, width: 500, height: 300, offset: 0, sbMax: [7, 60] } };
  const p = read()!;
  expect([p.x(0), p.x(2), p.step, p.left, p.right, p.bottom]).toEqual([7, 27, 10, 7, 507, 300]);
  unmount();
  expect(view).toBeNull();
  expect(project).toBeNull();
});

it('draws a new size at once, not at the next update', async () => {
  let resized = () => {};
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe() {} disconnect() {} });
  const onViewChange = vi.fn();
  render(() => (
    <NightVisionChart
      candles={() => []}
      indicators={() => []}
      title="BTC/USDT (Binance:Spot)"
      tz="utc"
      onNeedEarlier={() => {}}
      exposeView={() => {}}
      exposeProjection={() => {}}
      onViewChange={onViewChange}
    />
  ));
  await settle();
  const chart = nv.instances[0]!;
  document.querySelector('[data-pm-chart-engine]')!.getBoundingClientRect = () => new DOMRect(0, 0, 1500, 900);
  resized();
  await vi.waitFor(() => expect(chart.drawn).toEqual([1500]));
  expect(onViewChange).toHaveBeenCalledTimes(1);
});
