/**
 * Technical indicators for the Chart widget (#48) and the glue that turns them
 * into NightVision overlays. Pure functions: no React, no NightVision import.
 *
 * Input rows are NightVision OHLCV rows: [time ms, open, high, low, close, volume].
 * Every series starts after its warmup, so no point is drawn from partial data.
 */

export type OhlcvRow = number[];
export type IndicatorId = 'sma' | 'ema' | 'bb' | 'rsi' | 'macd';

export interface IndicatorSpec {
  id: IndicatorId;
  /** Legend and settings label. */
  label: string;
  /** One line under the label in the settings drawer. */
  hint: string;
  /** 'price': drawn over the candles; 'own': gets a pane below them. */
  pane: 'price' | 'own';
}

export const INDICATORS: readonly IndicatorSpec[] = [
  { id: 'sma', label: 'SMA 20', hint: 'Average close of the last 20 candles', pane: 'price' },
  { id: 'ema', label: 'EMA 50', hint: 'Average of 50 candles that weighs recent ones more', pane: 'price' },
  { id: 'bb', label: 'Bollinger 20, 2', hint: 'SMA 20 with bands 2 standard deviations away', pane: 'price' },
  { id: 'rsi', label: 'RSI 14', hint: 'Momentum from 0 to 100, lines at 70 and 30', pane: 'own' },
  { id: 'macd', label: 'MACD 12, 26, 9', hint: 'EMA 12 minus EMA 26, its signal line and histogram', pane: 'own' },
];

export const INDICATOR_IDS: readonly IndicatorId[] = INDICATORS.map((s) => s.id);

const CLOSE = 4;

/** Simple moving average of the close: [t, value]. */
export function sma(rows: readonly OhlcvRow[], period: number): number[][] {
  const out: number[][] = [];
  if (period < 1) return out;
  let sum = 0;
  for (let i = 0; i < rows.length; i++) {
    sum += rows[i][CLOSE];
    if (i >= period) sum -= rows[i - period][CLOSE];
    if (i >= period - 1) out.push([rows[i][0], sum / period]);
  }
  return out;
}

/** EMA of a plain series, aligned with it: NaN until the SMA seed at index period - 1. */
export function emaValues(values: readonly number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (period < 1 || values.length < period) return out;
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Exponential moving average of the close, seeded with the SMA of the first period: [t, value]. */
export function ema(rows: readonly OhlcvRow[], period: number): number[][] {
  const values = emaValues(rows.map((r) => r[CLOSE]), period);
  const out: number[][] = [];
  for (let i = 0; i < rows.length; i++) if (!Number.isNaN(values[i])) out.push([rows[i][0], values[i]]);
  return out;
}

/** Bollinger Bands on the close (population deviation): [t, upper, middle, lower]. */
export function bollinger(rows: readonly OhlcvRow[], period: number, mult: number): number[][] {
  const out: number[][] = [];
  if (period < 1) return out;
  for (let i = period - 1; i < rows.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += rows[j][CLOSE];
    const mid = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (rows[j][CLOSE] - mid) ** 2;
    const dev = Math.sqrt(sq / period) * mult;
    out.push([rows[i][0], mid + dev, mid, mid - dev]);
  }
  return out;
}

/** RSI with Wilder smoothing: [t, 0..100]. The first value is at index period. */
export function rsi(rows: readonly OhlcvRow[], period: number): number[][] {
  const out: number[][] = [];
  if (period < 1 || rows.length <= period) return out;
  const value = (gain: number, loss: number) =>
    loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = rows[i][CLOSE] - rows[i - 1][CLOSE];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= period;
  loss /= period;
  out.push([rows[period][0], value(gain, loss)]);
  for (let i = period + 1; i < rows.length; i++) {
    const d = rows[i][CLOSE] - rows[i - 1][CLOSE];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out.push([rows[i][0], value(gain, loss)]);
  }
  return out;
}

/** MACD in NightVision Histogram order: [t, histogram, macd, signal]. */
export function macd(rows: readonly OhlcvRow[], fast: number, slow: number, signal: number): number[][] {
  const closes = rows.map((r) => r[CLOSE]);
  const f = emaValues(closes, fast);
  const s = emaValues(closes, slow);
  const start = Math.max(fast, slow) - 1;
  const line = closes.map((_, i) => (i >= start ? f[i] - s[i] : NaN));
  const sig = new Array<number>(rows.length).fill(NaN);
  const tail = emaValues(line.slice(start), signal);
  for (let i = 0; i < tail.length; i++) sig[start + i] = tail[i];
  const out: number[][] = [];
  for (let i = start; i < rows.length; i++) {
    if (Number.isNaN(sig[i])) continue;
    out.push([rows[i][0], line[i] - sig[i], line[i], sig[i]]);
  }
  return out;
}

/** The series an indicator draws, from the candles. */
export function indicatorData(id: IndicatorId, rows: readonly OhlcvRow[]): number[][] {
  switch (id) {
    case 'sma': return sma(rows, 20);
    case 'ema': return ema(rows, 50);
    case 'bb': return bollinger(rows, 20, 2);
    case 'rsi': return rsi(rows, 14);
    case 'macd': return macd(rows, 12, 26, 9);
  }
}

// ---- NightVision glue ----

export interface NvOverlay {
  name: string;
  type: string;
  data: number[][];
  main?: boolean;
  props?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface NvPane {
  overlays: NvOverlay[];
  settings?: Record<string, unknown>;
  [key: string]: unknown;
}

const OVERLAY: Record<IndicatorId, { type: string; props: Record<string, unknown> }> = {
  sma: { type: 'Spline', props: { color: '#f59e0b', lineWidth: 1.5 } },
  ema: { type: 'Spline', props: { color: '#3b82f6', lineWidth: 1.5 } },
  bb: { type: 'Band', props: { color: '#a855f7', backColor: '#a855f714', showMid: true } },
  rsi: { type: 'Range', props: { color: '#a855f7', upperBand: 70, lowerBand: 30 } },
  macd: { type: 'Histogram', props: { colorValue: '#3b82f6', colorSignal: '#f59e0b' } },
};

const specOf = (id: IndicatorId) => INDICATORS.find((s) => s.id === id)!;

/** Decimals of a number as written, e.g. 122.5 -> 1, 1e-7 -> 7. */
function decimals(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const [mantissa, exp] = String(v).split('e');
  const frac = (mantissa.split('.')[1] ?? '').length;
  return Math.max(0, frac - Number(exp ?? 0));
}

/**
 * Price decimals of the candles (open and close of the last 10 rows, at most
 * 10). NightVision takes each scale's precision from its overlays, so
 * indicator overlays carry this one instead of the 14 digits of a float average.
 */
export function pricePrecision(rows: readonly OhlcvRow[]): number {
  let prec = 0;
  for (const r of rows.slice(-10)) prec = Math.max(prec, decimals(r[1]), decimals(r[CLOSE]));
  return Math.min(prec, 10);
}

function precisionFor(id: IndicatorId, rows: readonly OhlcvRow[]): number {
  if (id === 'rsi') return 2;
  const prec = pricePrecision(rows);
  return id === 'macd' ? Math.min(prec + 2, 10) : prec;
}

/** The indicator an overlay draws, or undefined for candles, volume and the rest. */
export function overlayIndicator(ov: NvOverlay): IndicatorId | undefined {
  const id = ov.settings?.indicator;
  return typeof id === 'string' && (INDICATOR_IDS as readonly string[]).includes(id) ? (id as IndicatorId) : undefined;
}

export function indicatorOverlay(id: IndicatorId, rows: readonly OhlcvRow[]): NvOverlay {
  const { type, props } = OVERLAY[id];
  return {
    name: specOf(id).label,
    type,
    data: indicatorData(id, rows),
    props: { ...props },
    settings: { indicator: id, precision: precisionFor(id, rows) },
  };
}

/** Indicator ids the panes draw now, in drawing order. */
export function indicatorsIn(panes: readonly NvPane[] | undefined): IndicatorId[] {
  const ids: IndicatorId[] = [];
  for (const pane of panes ?? []) for (const ov of pane.overlays ?? []) {
    const id = overlayIndicator(ov);
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * Returns new panes with exactly the enabled indicators: price indicators join
 * the first (candles) pane after its own overlays, the others get a pane each
 * at the bottom. Candles stay overlay 0 of pane 0, which the live and history
 * update paths rely on. Other panes (volume) are kept as they are.
 */
export function withIndicators(panes: readonly NvPane[], rows: readonly OhlcvRow[], enabled: readonly IndicatorId[]): NvPane[] {
  const isIndicatorPane = (p: NvPane) => p.overlays.length > 0 && p.overlays.every((ov) => overlayIndicator(ov));
  const kept = panes.filter((p) => !isIndicatorPane(p)).map((p) => ({ ...p, overlays: p.overlays.filter((ov) => !overlayIndicator(ov)) }));
  if (kept.length === 0) return kept;
  const order = INDICATOR_IDS.filter((id) => enabled.includes(id));
  for (const id of order) {
    if (specOf(id).pane === 'price') kept[0].overlays.push(indicatorOverlay(id, rows));
  }
  for (const id of order) {
    if (specOf(id).pane === 'own') kept.push({ overlays: [indicatorOverlay(id, rows)] });
  }
  return kept;
}

/**
 * Recomputes every indicator overlay from the candles after a live tick or a
 * history load. Arrays are refilled in place, so NightVision's views over them
 * stay valid. Returns true when something was refreshed.
 */
export function refreshIndicators(panes: readonly NvPane[] | undefined, rows: readonly OhlcvRow[]): boolean {
  let changed = false;
  for (const pane of panes ?? []) for (const ov of pane.overlays ?? []) {
    const id = overlayIndicator(ov);
    if (!id) continue;
    const next = indicatorData(id, rows);
    const data = ov.data;
    data.length = next.length;
    for (let i = 0; i < next.length; i++) data[i] = next[i];
    changed = true;
  }
  return changed;
}
