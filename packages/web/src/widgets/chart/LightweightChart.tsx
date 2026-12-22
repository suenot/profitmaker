import { For, Show, createEffect, createSignal, onSettled } from 'solid-js';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Logical,
  type LogicalRange,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { tzOffsetHours } from '../../lib/time';
import { formatCompact } from '../format';
import { EARLIER_BUFFER, type ChartEngineProps } from './engine';
import { INDICATORS, INDICATOR_COLORS, RSI_BANDS, indicatorData, pricePrecision, type IndicatorId, type OhlcvRow } from './indicators';
import { readPalette, withAlpha, type ChartPalette } from './palette';
import { syncRows } from './series';

interface Drawn {
  id: IndicatorId;
  series: ISeriesApi<SeriesType>[];
}

interface Api {
  chart: IChartApi;
  candles: ISeriesApi<'Candlestick'>;
  volume: ISeriesApi<'Histogram'>;
  palette: ChartPalette;
}

/** The library's attribution logo with its margin, px. */
const LOGO_WIDTH = 44;

const QUIET = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false } as const;

/**
 * The TradingView Lightweight Charts engine: candles with volume at the
 * bottom of the main pane, price indicators over the candles, RSI and MACD
 * in panes below, a legend with the values under the cursor. Lightweight
 * Charts draws UTC, so times are moved into the terminal time zone (one
 * offset for the whole chart, as NightVision does).
 */
export default function LightweightChart(props: ChartEngineProps) {
  let host: HTMLDivElement | undefined;
  const [api, setApi] = createSignal<Api | null>(null);
  const [hover, setHover] = createSignal<number | null>(null);
  const [rowsVersion, setRowsVersion] = createSignal(0);
  const rows: OhlcvRow[] = [];
  let drawn: Drawn[] = [];
  let drawnKey: string | null = null;
  let precision = 2;
  const offsetMs = tzOffsetHours(props.tz) * 3_600_000;
  const time = (ms: number) => Math.floor((ms + offsetMs) / 1000) as UTCTimestamp;

  onSettled(() => {
    if (!host) return;
    const el = host;
    const p = readPalette(el);
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: p.back },
        textColor: p.text,
        fontSize: 11,
        fontFamily: getComputedStyle(el).fontFamily,
        panes: { separatorColor: p.border, separatorHoverColor: withAlpha(p.border, 0.6) },
        attributionLogo: true,
      },
      grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
      rightPriceScale: { borderColor: p.border },
      timeScale: { borderColor: p.border, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const candles = chart.addSeries(CandlestickSeries, { upColor: p.up, downColor: p.down, wickUpColor: p.up, wickDownColor: p.down, borderVisible: false });
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0.25 } });
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: '', priceFormat: { type: 'volume' }, ...QUIET });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    const onRange = (r: LogicalRange | null) => {
      props.onViewChange();
      if (r && rows.length > 0 && r.from <= (r.to - r.from) * EARLIER_BUFFER) props.onNeedEarlier();
    };
    const onMove = (param: MouseEventParams<Time>) => {
      setHover(param.logical === undefined ? null : Math.round(param.logical));
      // Dragging the line between two panes has no event of its own.
      props.onViewChange();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    chart.timeScale().subscribeSizeChange(props.onViewChange);
    chart.subscribeCrosshairMove(onMove);
    setApi({ chart, candles, volume, palette: p });
    props.exposeView(() => {
      const r = chart.timeScale().getVisibleLogicalRange();
      // The view is counted in candles and may reach past both ends of them.
      const first = r && rows[Math.max(0, Math.ceil(r.from))];
      const last = r && rows[Math.min(rows.length - 1, Math.floor(r.to))];
      return first && last && first[0]! <= last[0]! ? [first[0]!, last[0]!] : null;
    });
    props.exposeProjection(() => {
      if (rows.length === 0) return null;
      const scale = chart.timeScale();
      return {
        x: (i) => scale.logicalToCoordinate(i as Logical) ?? NaN,
        step: scale.options().barSpacing,
        // The library's logo sits in the corner of the lowest pane; marks must not cover it.
        left: chart.panes().length > 1 ? 0 : LOGO_WIDTH,
        right: scale.width(),
        bottom: chart.paneSize(0).height,
      };
    });
    return () => {
      props.exposeView(null);
      props.exposeProjection(null);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      chart.timeScale().unsubscribeSizeChange(props.onViewChange);
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
    };
  });

  const bar = (r: OhlcvRow) => ({ time: time(r[0]!), open: r[1]!, high: r[2]!, low: r[3]!, close: r[4]! });
  const vol = (r: OhlcvRow, p: ChartPalette) => ({ time: time(r[0]!), value: r[5]!, color: withAlpha(r[4]! >= r[1]! ? p.up : p.down, 0.5) });

  /** Creates the series of the enabled indicators; RSI and MACD get a pane each below the candles. */
  function drawIndicators(a: Api, ids: readonly IndicatorId[]) {
    for (const d of drawn) for (const s of d.series) a.chart.removeSeries(s);
    drawn = [];
    let pane = 0;
    const price = { type: 'price' as const, precision, minMove: 10 ** -precision };
    for (const id of ids) {
      const line = (color: string, paneIndex: number, extra: Record<string, unknown> = {}) =>
        a.chart.addSeries(LineSeries, { color, lineWidth: 1, priceFormat: price, ...QUIET, ...extra }, paneIndex) as ISeriesApi<SeriesType>;
      switch (id) {
        case 'sma':
          drawn.push({ id, series: [line(INDICATOR_COLORS.sma, 0)] });
          break;
        case 'ema':
          drawn.push({ id, series: [line(INDICATOR_COLORS.ema, 0)] });
          break;
        case 'bb':
          drawn.push({ id, series: [line(INDICATOR_COLORS.bb, 0), line(INDICATOR_COLORS.bb, 0, { lineStyle: LineStyle.Dashed }), line(INDICATOR_COLORS.bb, 0)] });
          break;
        case 'rsi': {
          pane++;
          const s = line(INDICATOR_COLORS.rsi, pane, { priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
          for (const level of [RSI_BANDS.upper, RSI_BANDS.lower]) {
            s.createPriceLine({ price: level, color: a.palette.text, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '' });
          }
          drawn.push({ id, series: [s] });
          break;
        }
        case 'macd': {
          pane++;
          const macdPrice = { type: 'price' as const, precision: Math.min(precision + 2, 10), minMove: 10 ** -Math.min(precision + 2, 10) };
          const hist = a.chart.addSeries(HistogramSeries, { priceFormat: macdPrice, ...QUIET }, pane) as ISeriesApi<SeriesType>;
          drawn.push({ id, series: [hist, line(INDICATOR_COLORS.macdValue, pane, { priceFormat: macdPrice }), line(INDICATOR_COLORS.macdSignal, pane, { priceFormat: macdPrice })] });
          break;
        }
      }
    }
    const panes = a.chart.panes();
    panes.forEach((p, i) => p.setStretchFactor(i === 0 ? 3 : 1));
  }

  /** Indicator series data from the rows: [t, ...values] per point. */
  function fillIndicators(a: Api) {
    for (const d of drawn) {
      const points = indicatorData(d.id, rows);
      d.series.forEach((s, k) => {
        if (d.id === 'macd' && k === 0) {
          s.setData(points.map((pt) => ({ time: time(pt[0]!), value: pt[1]!, color: withAlpha(pt[1]! >= 0 ? a.palette.up : a.palette.down, 0.6) })));
        } else {
          s.setData(points.map((pt) => ({ time: time(pt[0]!), value: pt[k + 1]! })));
        }
      });
    }
  }

  createEffect(
    () => ({ a: api(), candles: props.candles(), ids: props.indicators() }),
    ({ a, candles, ids }) => {
      if (!a) return;
      const before = rows.length;
      const change = syncRows(rows, candles);
      const key = ids.join();
      if (change.kind === 'full' || (change.kind === 'tail' && change.from < before - 1)) {
        precision = pricePrecision(rows);
        a.candles.applyOptions({ priceFormat: { type: 'price', precision, minMove: 10 ** -precision } });
        a.candles.setData(rows.map(bar));
        a.volume.setData(rows.map((r) => vol(r, a.palette)));
      } else if (change.kind === 'tail') {
        for (let i = change.from; i < rows.length; i++) {
          a.candles.update(bar(rows[i]!));
          a.volume.update(vol(rows[i]!, a.palette));
        }
      }
      if (key !== drawnKey) {
        drawnKey = key;
        drawIndicators(a, ids);
        fillIndicators(a);
      } else if (change.kind !== 'none') {
        fillIndicators(a);
      }
      if (change.kind !== 'none') setRowsVersion((v) => v + 1);
      props.onViewChange();
    },
  );

  /** The row the legend describes: the one under the cursor, else the last. */
  const legendRow = () => {
    rowsVersion();
    const h = hover();
    return (h !== null ? rows[h] : undefined) ?? rows[rows.length - 1] ?? null;
  };
  const fmt = (v: number) => v.toFixed(precision);

  return (
    <div class="absolute inset-0 h-full w-full" data-pm-chart-engine="lightweight" data-pm-differs="chart-canvas">
      <div ref={(e) => (host = e)} class="absolute inset-0" />
      <div class="pointer-events-none absolute top-2 left-2 z-[5] space-y-0.5 rounded-md bg-terminal-bg/75 px-1.5 py-1 font-mono text-xs text-terminal-muted" data-pm-part="legend">
        <div class="text-sm text-terminal-text">{props.title}</div>
        <Show when={legendRow()}>
          {(r) => (
            <div class={r()[4]! >= r()[1]! ? 'text-terminal-positive' : 'text-terminal-negative'}>
              O {fmt(r()[1]!)} H {fmt(r()[2]!)} L {fmt(r()[3]!)} C {fmt(r()[4]!)} <span class="text-terminal-muted">V {formatCompact(r()[5]!)}</span>
            </div>
          )}
        </Show>
        <For each={INDICATORS.filter((s) => props.indicators().includes(s.id))}>
          {(s) => <div>{s.label}</div>}
        </For>
      </div>
    </div>
  );
}
