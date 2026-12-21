import { readColors, rgbOf } from '../chart/palette';
import { inkOn } from '../../appearance/appearance';
import { priceAt, type CondCell, type LadderRow } from '../dom/ladder';
import { clusterSummary, rowSpan, rowTop, yOf, type AxisView, type ClusterCandle, type TickCandle } from './model';

/**
 * Canvas drawing of the Scalper panes. Colors come from the terminal theme
 * (the book and price colors of the DOM Ladder and the order book), not from
 * a palette of the widget's own: React drew every theme in one dark palette.
 */

export interface ScalperColors {
  text: string;
  muted: string;
  grid: string;
  raised: string;
  bid: string;
  ask: string;
  bidBar: string;
  askBar: string;
  mine: string;
  /** Conditional orders the server keeps: their tags in the own-orders columns. */
  server: string;
  /** Trade sides (bubbles, clusters, candles): the price-up and price-down colors, never the book's text color. */
  up: string;
  down: string;
  /** The window fill, under the cluster footer. */
  surface: string;
}

const TOKENS: Readonly<Record<keyof ScalperColors, string>> = {
  text: 'var(--text)',
  muted: 'var(--muted)',
  grid: 'var(--chart-grid, var(--border))',
  raised: 'var(--raised)',
  bid: 'var(--pm-book-bid-text)',
  ask: 'var(--pm-book-ask-text)',
  bidBar: 'var(--pm-book-bid-bar)',
  askBar: 'var(--pm-book-ask-bar)',
  // Plain hex: Tailwind's oklch would need a canvas readback, which fingerprint-resistant browsers answer with noise.
  mine: '#fbbf24',
  server: '#38bdf8',
  up: 'var(--price-up)',
  down: 'var(--price-down)',
  surface: 'var(--window, var(--surface))',
};

export const readScalperColors = (el: Element): ScalperColors => readColors(el, TOKENS);

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const rgba = (hex: string, a: number) => `rgba(${rgbOf(hex)},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
const font = (ctx: CanvasRenderingContext2D, rowHeight: number) => {
  ctx.font = `${rowHeight >= 16 ? 11 : 10}px ${MONO}`;
  ctx.textBaseline = 'middle';
};
/** Text fits a row from this height on. */
const TEXT_ROW = 11;

function waiting(ctx: CanvasRenderingContext2D, w: number, h: number, c: ScalperColors, text: string) {
  ctx.font = `11px ${MONO}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = c.muted;
  ctx.fillText(text, w / 2, h / 2);
}

/** The last print's price across a chart pane, dashed. */
function lastLine(ctx: CanvasRenderingContext2D, view: AxisView, w: number, h: number, c: ScalperColors, price: number | null) {
  if (price === null) return;
  const y = Math.round(yOf(view, h, price)) + 0.5;
  if (y < 0 || y > h) return;
  ctx.strokeStyle = rgba(c.text, 0.55);
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(0, y);
  ctx.lineTo(w, y);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Price labels on the right edge of a chart pane, every few rows; returns the width they take. */
function priceScale(ctx: CanvasRenderingContext2D, view: AxisView, w: number, h: number, c: ScalperColors, decimals: number): number {
  if (w < 140) return 0;
  font(ctx, view.rowHeight);
  const { top, bottom } = rowSpan(view, h);
  const labelW = Math.ceil(ctx.measureText(priceAt(top, view.step).toFixed(decimals)).width) + 8;
  const every = Math.max(1, Math.ceil(28 / view.rowHeight));
  ctx.textAlign = 'right';
  for (let k = top; k >= bottom; k--) {
    if (k % every !== 0) continue;
    const y = rowTop(view, h, k) + view.rowHeight / 2;
    if (y < 6 || y > h - 6) continue;
    ctx.fillStyle = rgba(c.grid, 0.6);
    ctx.fillRect(0, Math.round(y), w - labelW, 1);
    ctx.fillStyle = c.muted;
    ctx.fillText(priceAt(k, view.step).toFixed(decimals), w - 3, y);
  }
  ctx.fillStyle = rgba(c.grid, 0.9);
  ctx.fillRect(w - labelW, 0, 1, h);
  return labelW;
}

// ---- book ------------------------------------------------------------------------

/** Where a click on the book lands: your own size (cancel) or a side (limit order). */
export type BookZone = 'myBid' | 'bid' | 'ask' | 'myAsk';

/** Columns of the book pane: own buy sizes (`my` px wide), bids, prices, asks, own sell sizes. */
export function bookColumns(width: number, ownWidth: number) {
  // The own-size columns give way on a narrow pane, so both sides stay clickable.
  const my = Math.min(ownWidth, Math.floor(width / 4));
  const price = Math.round(Math.min(96, Math.max(56, width * 0.24)));
  const mid = width / 2;
  return { my, bidL: my, bidR: mid - price / 2, mid, askL: mid + price / 2, askR: width - my };
}

export function bookZoneAt(width: number, my: number, x: number): BookZone {
  const c = bookColumns(width, my);
  if (x < c.my) return 'myBid';
  if (x >= width - c.my) return 'myAsk';
  return x < c.mid ? 'bid' : 'ask';
}

export interface BookFrame {
  view: AxisView;
  rows: readonly LadderRow[];
  bestBid: number | null;
  bestAsk: number | null;
  /** Row in the middle of the book: rows above it read as asks. */
  mid: number | null;
  /** Row of the last print. */
  last: number | null;
  maxSize: number;
  decimals: number;
  size: (v: number) => string;
  /** Width of the own-size columns, px: wide enough for the longest own size. */
  myWidth: number;
  /** Own order sizes, every digit (book sizes may be compact). */
  own: (v: number) => string;
  /** The spread as a share of the price ("0.01%"), shown in the gap between the best ask and bid. */
  spread: string | null;
  hover: { row: number; zone: BookZone } | null;
}

/** The text of an own-orders cell: your size, then the tags of the server's conditional orders. */
export function ownCellText(mine: number, cond: CondCell | undefined, own: (v: number) => string): { text: string; server: boolean }[] {
  const parts: { text: string; server: boolean }[] = [];
  if (mine) parts.push({ text: own(mine), server: false });
  if (cond) parts.push({ text: mine ? cond.tag : `${cond.tag} ${own(cond.size)}`, server: true });
  return parts;
}

/** An own-orders cell, ending at `x` on the buy side and starting there on the sell side. */
function drawOwn(ctx: CanvasRenderingContext2D, f: BookFrame, c: ScalperColors, side: 'buy' | 'sell', mine: number, cond: CondCell | undefined, x: number, y: number) {
  const parts = ownCellText(mine, cond, f.own);
  if (!parts.length) return;
  ctx.textAlign = 'left';
  const gap = ctx.measureText(' ').width;
  const widths = parts.map((p) => ctx.measureText(p.text).width);
  let at = side === 'buy' ? x - widths.reduce((a, b) => a + b, 0) - gap * (parts.length - 1) : x;
  parts.forEach((p, i) => {
    ctx.fillStyle = p.server ? c.server : c.mine;
    ctx.fillText(p.text, at, y);
    at += widths[i]! + gap;
  });
}

export function drawBook(ctx: CanvasRenderingContext2D, w: number, h: number, f: BookFrame | null, c: ScalperColors) {
  ctx.clearRect(0, 0, w, h);
  if (!f) return waiting(ctx, w, h, c, 'Waiting for the order book...');
  const { view } = f;
  const rh = view.rowHeight;
  const col = bookColumns(w, f.myWidth);
  font(ctx, rh);
  const sideW = Math.max(1, col.bidR - col.bidL);
  for (const r of f.rows) {
    const top = Math.round(rowTop(view, h, r.index));
    if (top > h || top + rh < 0) continue;
    if (f.bestBid !== null && f.bestAsk !== null && r.index > f.bestBid && r.index < f.bestAsk) {
      ctx.fillStyle = rgba(c.raised, 0.6);
      ctx.fillRect(0, top, w, rh);
    }
    if (f.hover?.row === r.index) {
      const z = f.hover.zone;
      const [x0, x1] = z === 'myBid' ? [0, col.my] : z === 'myAsk' ? [col.askR, w] : z === 'bid' ? [col.bidL, col.mid] : [col.mid, col.askR];
      ctx.fillStyle = rgba(c.text, 0.1);
      ctx.fillRect(x0, top, x1 - x0, rh);
    }
    if (r.bid && f.maxSize > 0) {
      const bw = (r.bid / f.maxSize) * sideW;
      ctx.fillStyle = c.bidBar;
      ctx.fillRect(col.bidR - bw, top + 1, bw, rh - 2);
    }
    if (r.ask && f.maxSize > 0) {
      const aw = (r.ask / f.maxSize) * sideW;
      ctx.fillStyle = c.askBar;
      ctx.fillRect(col.askL, top + 1, aw, rh - 2);
    }
    ctx.fillStyle = rgba(c.grid, 0.35);
    ctx.fillRect(0, top + rh - 1, w, 1);
    if (rh < TEXT_ROW) continue;
    const y = top + rh / 2;
    if (r.bid) {
      ctx.textAlign = 'right';
      ctx.fillStyle = c.bid;
      ctx.fillText(f.size(r.bid), col.bidR - 4, y);
    }
    if (r.ask) {
      ctx.textAlign = 'left';
      ctx.fillStyle = c.ask;
      ctx.fillText(f.size(r.ask), col.askL + 4, y);
    }
    drawOwn(ctx, f, c, 'buy', r.myBid, r.condBuy, col.my - 3, y);
    drawOwn(ctx, f, c, 'sell', r.myAsk, r.condSell, col.askR + 3, y);
    const isLast = f.last === r.index;
    // The best bid and ask stand out: their price cells take the side's color.
    const best = r.index === f.bestAsk ? c.down : r.index === f.bestBid ? c.up : null;
    if (best) {
      ctx.fillStyle = rgba(best, 0.85);
      ctx.fillRect(col.bidR, top, col.askL - col.bidR, rh);
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = best ? inkOn(best.slice(0, 7)) : isLast ? c.text : f.mid !== null && r.index > f.mid ? rgba(c.ask, 0.85) : rgba(c.bid, 0.85);
    ctx.fillText(r.price.toFixed(f.decimals), col.mid, y);
    if (f.spread && f.bestAsk !== null && f.bestBid !== null && f.bestAsk - f.bestBid > 1 && r.index === f.bestAsk - 1) {
      ctx.fillStyle = c.muted;
      ctx.fillText(f.spread, col.mid, y);
    }
    if (isLast) {
      ctx.strokeStyle = rgba(c.text, 0.7);
      ctx.lineWidth = 1;
      ctx.strokeRect(col.bidR + 0.5, top + 0.5, col.askL - col.bidR - 1, rh - 1);
    }
  }
  ctx.fillStyle = rgba(c.grid, 0.8);
  ctx.fillRect(col.my, 0, 1, h);
  ctx.fillRect(col.askR, 0, 1, h);
}

// ---- clusters --------------------------------------------------------------------

export interface ClusterFrame {
  view: AxisView;
  candles: readonly ClusterCandle[];
  maxCell: number;
  lastPrice: number | null;
  volume: (v: number) => string;
  /** The candle's start as a clock label (08:26, or 08:26:05 under a minute). */
  time: (us: number) => string;
}

export const CLUSTER_MAX_WIDTH = 80;
/** Footer rows under the clusters: volume, delta, time. */
const FOOTER_ROWS = 3;

/**
 * Clusters: one column per candle. A cell's bar grows with its share of the
 * column's biggest cell and takes the color of the side that traded more;
 * the biggest cell (the point of control) is outlined. Under the columns,
 * each candle's volume, delta and time.
 */
export function drawClusters(ctx: CanvasRenderingContext2D, w: number, h: number, f: ClusterFrame, c: ScalperColors) {
  ctx.clearRect(0, 0, w, h);
  if (!f.candles.length) return waiting(ctx, w, h, c, 'Waiting for trades...');
  const { view } = f;
  const rh = view.rowHeight;
  font(ctx, rh);
  const n = f.candles.length;
  const colW = Math.max(8, Math.min(CLUSTER_MAX_WIDTH, w / n));
  const withText = colW >= 26 && rh >= TEXT_ROW;
  const fh = Math.max(rh, 15);
  const footer = h > fh * FOOTER_ROWS * 4 ? fh * FOOTER_ROWS : 0;
  const { top: topRow, bottom: bottomRow } = rowSpan(view, h);
  const sums = f.candles.map(clusterSummary);
  f.candles.forEach((candle, i) => {
    const x = Math.round(w - (n - i) * colW);
    if (x + colW < 0) return;
    const sum = sums[i]!;
    for (const [k, cell] of candle.cells) {
      if (k > topRow || k < bottomRow) continue;
      const top = Math.round(rowTop(view, h, k));
      const total = cell.buy + cell.sell;
      const share = sum.max > 0 ? total / sum.max : 0;
      ctx.fillStyle = rgba(cell.buy >= cell.sell ? c.up : c.down, 0.5);
      ctx.fillRect(x + 1, top + 1, Math.max(1, (colW - 2) * share), rh - 2);
      if (k === sum.poc) {
        ctx.strokeStyle = c.mine;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 1.5, top + 0.5, colW - 3, rh - 1);
      }
      if (withText) {
        ctx.textAlign = 'left';
        ctx.fillStyle = c.text;
        ctx.fillText(f.volume(total), x + 4, top + rh / 2);
      }
    }
    ctx.fillStyle = rgba(c.grid, 0.7);
    ctx.fillRect(x, 0, 1, h);
  });
  lastLine(ctx, view, w, h, c, f.lastPrice);
  if (!footer) return;
  // The footer covers the lowest rows, so the price rows stay aligned with the other panes.
  const y0 = h - footer;
  ctx.fillStyle = c.surface;
  ctx.fillRect(0, y0, w, footer);
  ctx.fillStyle = rgba(c.grid, 0.9);
  ctx.fillRect(0, y0, w, 1);
  ctx.textAlign = 'center';
  // Time labels that would overlap skip columns, counted from the newest one.
  const timeW = ctx.measureText(f.time(f.candles[n - 1]!.time_us)).width + 6;
  const every = Math.max(1, Math.ceil(timeW / colW));
  f.candles.forEach((candle, i) => {
    const x = Math.round(w - (n - i) * colW);
    if (x + colW < 0) return;
    const sum = sums[i]!;
    const cx = x + colW / 2;
    if (sum.delta !== 0) {
      ctx.fillStyle = rgba(sum.delta > 0 ? c.up : c.down, 0.55);
      ctx.fillRect(x + 1, y0 + fh + 1, colW - 2, fh - 2);
    }
    if (colW >= 26) {
      ctx.fillStyle = c.text;
      ctx.fillText(f.volume(sum.volume), cx, y0 + fh / 2);
      ctx.fillText(f.volume(sum.delta), cx, y0 + fh * 1.5);
    }
    if ((n - 1 - i) % every === 0) {
      ctx.fillStyle = c.muted;
      ctx.fillText(f.time(candle.time_us), Math.min(w - timeW / 2, Math.max(timeW / 2, cx)), y0 + fh * 2.5);
    }
    ctx.fillStyle = rgba(c.grid, 0.7);
    ctx.fillRect(x, y0, 1, footer);
  });
}

// ---- tick candles and bubbles ----------------------------------------------------

export interface TickFrame {
  view: AxisView;
  candles: readonly TickCandle[];
  lastPrice: number | null;
  decimals: number;
}

export function drawTicks(ctx: CanvasRenderingContext2D, w: number, h: number, f: TickFrame, c: ScalperColors) {
  ctx.clearRect(0, 0, w, h);
  if (!f.candles.length) return waiting(ctx, w, h, c, 'Waiting for trades...');
  const { view } = f;
  const chartW = w - priceScale(ctx, view, w, h, c, f.decimals);
  const n = f.candles.length;
  const colW = Math.max(3, Math.min(20, chartW / n));
  const body = Math.max(1, Math.floor(colW * 0.7));
  f.candles.forEach((k, i) => {
    const x = chartW - (n - i) * colW;
    if (x + colW < 0) return;
    const cx = Math.round(x + colW / 2);
    const up = k.close >= k.open;
    ctx.fillStyle = up ? c.up : c.down;
    const hi = yOf(view, h, k.high);
    const lo = yOf(view, h, k.low);
    ctx.fillRect(cx, Math.round(hi), 1, Math.max(1, Math.round(lo - hi)));
    const o = yOf(view, h, k.open);
    const cl = yOf(view, h, k.close);
    ctx.fillRect(Math.round(cx - body / 2), Math.round(Math.min(o, cl)), body, Math.max(2, Math.round(Math.abs(o - cl))));
  });
  lastLine(ctx, view, chartW, h, c, f.lastPrice);
}

export function drawBubbles(ctx: CanvasRenderingContext2D, w: number, h: number, f: TickFrame, c: ScalperColors) {
  ctx.clearRect(0, 0, w, h);
  if (!f.candles.length) return waiting(ctx, w, h, c, 'Waiting for trades...');
  const { view } = f;
  const chartW = w - priceScale(ctx, view, w, h, c, f.decimals);
  const n = f.candles.length;
  const colW = Math.max(6, Math.min(40, chartW / n));
  const maxR = Math.max(3, Math.min(colW / 2 + 6, view.rowHeight * 2, 22));
  let maxVol = 0;
  for (const k of f.candles) maxVol = Math.max(maxVol, k.volume);
  f.candles.forEach((k, i) => {
    const x = chartW - (n - i) * colW + colW / 2;
    if (x + maxR < 0) return;
    const y = yOf(view, h, k.vwap);
    if (y < -maxR || y > h + maxR) return;
    const share = maxVol > 0 ? k.volume / maxVol : 0;
    // Area, not radius, follows volume: a linear radius makes 4x look 16x.
    const r = Math.max(2, Math.sqrt(share) * maxR);
    const color = k.buy >= k.sell ? c.up : c.down;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = rgba(color, 0.25 + 0.35 * share);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  });
  lastLine(ctx, view, chartW, h, c, f.lastPrice);
}
