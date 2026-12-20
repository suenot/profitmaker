import type { HeatmapSlice, HeatmapTrade } from './history';
import type { ColorScale } from './config';

/**
 * Draws the historical-DOM heatmap (React: charts/Heatmap, ported from the
 * ui-profitmaker-cc library, after flowsurface): one column per slice colored
 * by resting size, the mid path, trades on top, the live depth histogram and
 * the price axis on the right.
 */

type Rgb = [number, number, number];
type Ramp = [number, Rgb][];

export interface HeatmapColors {
  muted: string;
  border: string;
  /** Buy side and bids. */
  up: Rgb;
  /** Sell side and asks. */
  down: Rgb;
}

export interface HeatmapDrawOptions {
  width: number;
  height: number;
  slices: readonly HeatmapSlice[];
  trades: readonly HeatmapTrade[];
  colorScale: ColorScale;
  showTrades: boolean;
  showDepth: boolean;
  priceDecimals: number;
  colors: HeatmapColors;
}

export const PRICE_GUTTER = 56;
/** Smallest row a price bucket may take, so a row is drawn once, not as many overlapping rects. */
const MIN_ROW_PX = 2;
const MAX_ROWS = 600;
export const HEATMAP_BACK = '#08090c';
const BACK: Rgb = [8, 9, 12];
const WHITE: Rgb = [255, 255, 255];

const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

function rampColor(ramp: Ramp, t: number): Rgb {
  for (let i = 1; i < ramp.length; i++) {
    const [t1, c1] = ramp[i]!;
    if (t <= t1) {
      const [t0, c0] = ramp[i - 1]!;
      return mix(c0, c1, (t - t0) / (t1 - t0 || 1));
    }
  }
  return ramp[ramp.length - 1]![1];
}

/** A side ramp from a price color: a dark resting fill, the color, a near-white wall (the React ramps, in the terminal's price colors). */
export function sideRamp(color: Rgb): Ramp {
  return [
    [0, mix(BACK, color, 0.13)],
    [0.55, color],
    [1, mix(color, WHITE, 0.6)],
  ];
}

const HEAT: Ramp = [
  [0, [8, 10, 24]],
  [0.35, [30, 60, 170]],
  [0.6, [40, 190, 210]],
  [0.82, [240, 220, 60]],
  [1, [255, 255, 255]],
];

/** #rrggbb as [r, g, b]. */
export function rgbTriple(hex: string): Rgb {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : [128, 128, 128];
}

const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export function drawHeatmap(ctx: CanvasRenderingContext2D, o: HeatmapDrawOptions): void {
  const { width, height, slices, colors } = o;
  ctx.clearRect(0, 0, width, height);
  if (slices.length === 0) return;

  // The vertical range comes from the book alone: a print outside it is clamped to the edge row.
  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const s of slices)
    for (const l of s.levels) {
      if (l.price < minPrice) minPrice = l.price;
      if (l.price > maxPrice) maxPrice = l.price;
    }
  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) return;

  const sorted = [...new Set(slices.flatMap((s) => s.levels.map((l) => l.price)))].sort((a, b) => a - b);
  let rawStep = Infinity;
  for (let i = 1; i < sorted.length; i++) rawStep = Math.min(rawStep, sorted[i]! - sorted[i - 1]!);
  if (!Number.isFinite(rawStep) || rawStep <= 0) rawStep = 1;

  const plotW = width - PRICE_GUTTER;
  const cw = plotW / slices.length;
  const targetRows = Math.max(8, Math.min(MAX_ROWS, Math.floor(height / MIN_ROW_PX)));
  const rowsAtRawStep = Math.round((maxPrice - minPrice) / rawStep) + 1;
  const step = rawStep * Math.max(1, Math.ceil(rowsAtRawStep / targetRows));
  const rowCount = Math.max(1, Math.round((maxPrice - minPrice) / step) + 1);
  const rh = height / rowCount;
  const rowOf = (price: number) => Math.min(rowCount - 1, Math.max(0, Math.round((maxPrice - price) / step)));
  const yFor = (price: number) => rowOf(price) * rh;

  // Each slice folded into the bucketed rows once: sizes add up in a bucket.
  type Cell = { row: number; size: number; isAsk: boolean };
  const columns: Cell[][] = slices.map((slice) => {
    const byRow = new Map<number, Cell>();
    for (const l of slice.levels) {
      const row = rowOf(l.price);
      const cell = byRow.get(row);
      if (cell) cell.size += l.size;
      else byRow.set(row, { row, size: l.size, isAsk: l.side === 'ask' });
    }
    return [...byRow.values()];
  });
  let maxSize = 0;
  for (const column of columns) for (const cell of column) maxSize = Math.max(maxSize, cell.size);
  maxSize = maxSize || 1;

  ctx.fillStyle = HEATMAP_BACK;
  ctx.fillRect(0, 0, plotW, height);

  const askRamp = sideRamp(colors.down);
  const bidRamp = sideRamp(colors.up);
  const cellColor = (isAsk: boolean, t: number): string => {
    if (o.colorScale === 'heat') return rgba(rampColor(HEAT, t), 1);
    if (o.colorScale === 'mono') return rgba(colors.up, 0.08 + 0.9 * t);
    return rgba(rampColor(isAsk ? askRamp : bidRamp, Math.pow(t, 0.72)), 1);
  };
  columns.forEach((column, si) => {
    const x = si * cw;
    for (const cell of column) {
      const t = Math.min(1, cell.size / maxSize);
      if (t <= 0) continue;
      ctx.fillStyle = cellColor(cell.isAsk, t);
      ctx.fillRect(Math.floor(x), Math.floor(cell.row * rh), Math.ceil(cw), Math.max(1, Math.ceil(rh)));
    }
  });

  // The mid price across time.
  ctx.strokeStyle = 'rgba(220,225,235,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  slices.forEach((slice, si) => {
    const x = si * cw + cw / 2;
    const y = yFor(slice.mid) + rh / 2;
    if (si === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  const last = slices[slices.length - 1]!;
  if (o.showDepth && last.levels.length) {
    const lastMax = Math.max(...last.levels.map((l) => l.size)) || 1;
    const maxBar = Math.min(120, plotW * 0.28);
    for (const l of last.levels) {
      const w = (l.size / lastMax) * maxBar;
      if (w < 0.5) continue;
      ctx.fillStyle = rgba(l.side === 'ask' ? colors.down : colors.up, 0.85);
      ctx.fillRect(plotW - w, Math.floor(yFor(l.price)), w, Math.max(1, Math.ceil(rh)));
    }
  }

  // Trades go to the slice they belong to, not to a linear time scale: a
  // stalled book or a jumping exchange time would put them in the wrong column.
  if (o.showTrades && o.trades.length) {
    const times = slices.map((s) => s.time_us);
    const columnFor = (time: number) => {
      let lo = 0;
      let hi = times.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (times[m]! < time) lo = m + 1;
        else hi = m;
      }
      return lo;
    };
    let maxTrade = 0;
    for (const t of o.trades) maxTrade = Math.max(maxTrade, t.size);
    maxTrade = maxTrade || 1;
    for (const t of o.trades) {
      ctx.beginPath();
      ctx.arc((columnFor(t.time_us) + 0.5) * cw, yFor(t.price) + rh / 2, 2 + 9 * Math.sqrt(Math.min(1, t.size / maxTrade)), 0, Math.PI * 2);
      ctx.fillStyle = rgba(t.side === 'buy' ? colors.up : colors.down, 0.9);
      ctx.fill();
    }
  }

  // The current price across the plot.
  const y = yFor(last.mid) + rh / 2;
  ctx.strokeStyle = 'rgba(220,225,235,0.5)';
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y);
  ctx.lineTo(plotW, y);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = colors.muted;
  const labelEvery = Math.max(1, Math.ceil(16 / rh));
  for (let i = 0; i < rowCount; i += labelEvery) {
    const ly = i * rh + rh / 2;
    if (ly < 6 || ly > height - 4) continue;
    ctx.fillText((maxPrice - i * step).toFixed(o.priceDecimals), plotW + 6, ly);
  }
  ctx.strokeStyle = colors.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plotW + 0.5, 0);
  ctx.lineTo(plotW + 0.5, height);
  ctx.stroke();
}
