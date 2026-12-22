import { createEffect, createSignal, onSettled } from 'solid-js';
import { NightVision } from 'night-vision';
import { tzOffsetHours } from '../../lib/time';
import { EARLIER_BUFFER, type ChartEngineProps } from './engine';
import { refreshIndicators, withIndicators, type IndicatorId, type NvPane, type OhlcvRow } from './indicators';
import { readPalette, withAlpha, type ChartPalette } from './palette';
import { onRangeUpdate, type NightVisionEventBus } from './rangeListener';
import { candlesBetween, syncRows } from './series';

let seq = 0;

/** NightVision's color slots from the theme palette. */
function nvColors(p: ChartPalette): Record<string, string> {
  return {
    back: p.back,
    grid: p.grid,
    text: p.text,
    textHL: p.textStrong,
    textLG: p.textStrong,
    llValue: p.text,
    llBack: withAlpha(p.back, 0.47),
    scale: p.border,
    cross: p.text,
    candleUp: p.up,
    candleDw: p.down,
    wickUp: p.up,
    wickDw: p.down,
    volUp: withAlpha(p.up, 0.5),
    volDw: withAlpha(p.down, 0.5),
  };
}

function candleProps(p: ChartPalette): Record<string, string> {
  return {
    colorCandleUp: p.up,
    colorCandleDw: p.down,
    colorWickUp: p.up,
    colorWickDw: p.down,
    colorVolUp: withAlpha(p.up, 0.5),
    colorVolDw: withAlpha(p.down, 0.5),
  };
}

/** The part of NightVision's computed layout that says where candles are; absent before the first draw. */
interface NvLayout {
  main?: { time2x(ms: number): number; pxStep: number; width: number; height: number; offset: number; sbMax: [number, number] };
}

/** The chart's size as the React widget measured it: the box, at least 300 × 200. */
function sizeOf(el: HTMLElement): { width: number; height: number } {
  const r = el.getBoundingClientRect();
  return { width: Math.max(r.width || 600, 300), height: Math.max(r.height || 400, 200) };
}

/**
 * The NightVision engine: candles with volume in the main pane, price
 * indicators over them, RSI and MACD in panes below. NightVision reads the
 * rows array in place, so live candles change it in place too.
 */
export default function NightVisionChart(props: ChartEngineProps) {
  let host: HTMLDivElement | undefined;
  const [chart, setChart] = createSignal<NightVision | null>(null);
  const rows: OhlcvRow[] = [];
  let palette: ChartPalette | undefined;
  let drawn: string | null = null;
  let started = false;
  // NightVision throws on an update after destroy (its component is gone).
  let destroyed = false;

  /**
   * Lays the chart out after new data or a new size. NightVision passes both on
   * to its layout in a microtask that it has just queued: an update before it
   * would lay out the old size, or first data with no candle interval yet. This
   * one runs after it, still in the same frame.
   */
  const relayout = (nv: NightVision, what: 'layout' | 'data') =>
    queueMicrotask(() => {
      if (destroyed) return;
      nv.update(what);
      props.onViewChange();
    });

  onSettled(() => {
    if (!host) return;
    const el = host;
    const id = `pm-nv-${++seq}`;
    el.id = id;
    palette = readPalette(el);
    const size = sizeOf(el);
    const nv = new NightVision(id, {
      id,
      width: size.width,
      height: size.height,
      colors: nvColors(palette),
      timezone: tzOffsetHours(props.tz),
      data: { panes: [] },
    } as ConstructorParameters<typeof NightVision>[1]);
    const detach = onRangeUpdate(nv as unknown as { events: NightVisionEventBus }, (range) => {
      props.onViewChange();
      const oldest = rows[0]?.[0];
      if (oldest !== undefined && range[0] - oldest <= (range[1] - range[0]) * EARLIER_BUFFER) props.onNeedEarlier();
    });
    let frame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = sizeOf(el);
        const w = next.width !== nv.width;
        const h = next.height !== nv.height;
        if (!w && !h) return;
        // The public setters each schedule a full update on a timer: a corner drag that changes both
        // ran two updates a frame, a frame late. Both sizes at once, one update in this frame.
        const inner = nv as unknown as { comp?: { $set(p: { width: number; height: number }): void } };
        if (inner.comp) {
          inner.comp.$set({ width: next.width, height: next.height });
          relayout(nv, 'layout');
          return;
        }
        if (w) nv.width = next.width;
        if (h) nv.height = next.height;
        props.onViewChange();
      });
    });
    resize.observe(el);
    setChart(nv);
    props.exposeView(() => {
      // Null or empty before NightVision has data.
      const [from, to] = (nv.range ?? []) as number[];
      return Number.isFinite(from) && Number.isFinite(to) ? candlesBetween(rows, from!, to!) : null;
    });
    props.exposeProjection(() => {
      const main = (nv as unknown as { layout?: NvLayout | null }).layout?.main;
      if (!main || !started || destroyed || !Number.isFinite(main.pxStep)) return null;
      // The plot starts after the left price scale.
      const left = main.sbMax[0];
      return { x: (i) => left + main.time2x(rows[i]?.[0] ?? NaN), step: main.pxStep, left, right: left + main.width, bottom: main.offset + main.height };
    });
    return () => {
      props.exposeView(null);
      props.exposeProjection(null);
      destroyed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      detach();
      (nv as unknown as { destroy?: () => void }).destroy?.();
    };
  });

  createEffect(
    () => ({ nv: chart(), candles: props.candles(), ids: props.indicators() }),
    ({ nv, candles, ids }) => {
      if (!nv || !palette || destroyed) return;
      const change = syncRows(rows, candles);
      const key = ids.join();
      if (!started) {
        // NightVision picks its first view from the data it gets first and
        // keeps it: with fewer than two candles (the stream's open candle came
        // before the history) that view is empty for good, so wait.
        if (rows.length < 2) return;
        started = true;
        const panes: NvPane[] = [{ overlays: [{ name: props.title, type: 'Candles', data: rows, main: true, props: candleProps(palette) }] }];
        nv.data = { panes: withIndicators(panes, rows, ids as IndicatorId[]) } as NightVision['data'];
        drawn = key;
        relayout(nv, 'data');
        return;
      }
      const panes = (nv.data as { panes?: NvPane[] }).panes ?? [];
      if (key !== drawn) {
        nv.data = { ...nv.data, panes: withIndicators(panes, rows, ids as IndicatorId[]) } as NightVision['data'];
        drawn = key;
        relayout(nv, 'data');
        return;
      }
      if (change.kind === 'none') return;
      refreshIndicators(panes, rows);
      nv.update('data');
      props.onViewChange();
    },
  );

  return <div ref={(e) => (host = e)} class="absolute inset-0 h-full w-full" data-pm-chart-engine="nightvision" data-pm-differs="chart-canvas" />;
}
