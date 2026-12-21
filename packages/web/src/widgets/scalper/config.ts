import { GROUP_MULTIPLIERS } from '../orderbook/book';

/**
 * What a Scalper keeps in its widget config: the panes (which, in what order,
 * how wide), the bars, the aggregation and the order size. Everything is read
 * field by field, so a missing or foreign value falls back to its default.
 */

export type PaneId = 'cluster' | 'tick' | 'bubble' | 'book' | 'tape';

/** The panes in their default order; the digit keys 1 to 5 toggle them in this order. */
export const PANES: readonly { id: PaneId; label: string; title: string }[] = [
  { id: 'cluster', label: 'Clusters', title: 'Traded volume per price and candle' },
  { id: 'tick', label: 'Ticks', title: 'Candles of a fixed number of prints' },
  { id: 'bubble', label: 'Bubbles', title: 'One circle per tick candle, sized by volume' },
  { id: 'book', label: 'DOM', title: 'The book; click a side to place a limit order' },
  { id: 'tape', label: 'Tape', title: 'The latest prints' },
];

const PANE_IDS = PANES.map((p) => p.id);

export interface PaneLayout {
  order: PaneId[];
  visible: Record<PaneId, boolean>;
  /** Flex portions, not pixels: the panes follow the widget's width. */
  widths: Record<PaneId, number>;
}

export const MIN_PANE_WIDTH = 5;
export const MAX_PANE_WIDTH = 200;

export function defaultLayout(): PaneLayout {
  return {
    order: [...PANE_IDS],
    visible: { cluster: true, tick: false, bubble: true, book: true, tape: false },
    widths: { cluster: 20, tick: 15, bubble: 15, book: 30, tape: 20 },
  };
}

export const visiblePanes = (l: PaneLayout): PaneId[] => l.order.filter((id) => l.visible[id]);

/** Moves `dragged` to where `target` sits, the rest keeping their order. */
export function reorderPanes(order: readonly PaneId[], dragged: PaneId, target: PaneId): PaneId[] {
  const from = order.indexOf(dragged);
  const to = order.indexOf(target);
  if (dragged === target || from < 0 || to < 0) return [...order];
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, dragged);
  return next;
}

/** Moves the divider between two neighbors: one gives up what the other takes, and neither goes under the minimum. */
export function resizePanes(widths: Readonly<Record<PaneId, number>>, left: PaneId, right: PaneId, delta: number): Record<PaneId, number> {
  const l = widths[left];
  const r = widths[right];
  const d = Math.max(MIN_PANE_WIDTH - l, Math.min(r - MIN_PANE_WIDTH, delta));
  return { ...widths, [left]: l + d, [right]: r - d };
}

const isPane = (v: unknown): v is PaneId => (PANE_IDS as readonly unknown[]).includes(v);

/** A saved layout over the defaults: unknown panes dropped, missing ones appended in their default place. */
export function readLayout(raw: unknown): PaneLayout {
  const base = defaultLayout();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const saved = Array.isArray(r.order) ? [...new Set(r.order.filter(isPane))] : [];
  const order = [...saved, ...base.order.filter((id) => !saved.includes(id))];
  const visible = { ...base.visible };
  const widths = { ...base.widths };
  const v = r.visible && typeof r.visible === 'object' ? (r.visible as Record<string, unknown>) : {};
  const w = r.widths && typeof r.widths === 'object' ? (r.widths as Record<string, unknown>) : {};
  for (const id of PANE_IDS) {
    if (typeof v[id] === 'boolean') visible[id] = v[id] as boolean;
    const x = w[id];
    if (typeof x === 'number' && Number.isFinite(x) && x >= MIN_PANE_WIDTH && x <= MAX_PANE_WIDTH) widths[id] = x;
  }
  return { order, visible, widths };
}

/** Sections of the bottom bar. Order entry lives in the toolbar (React had it twice). */
export type BottomId = 'position' | 'pnl';
export const BOTTOM_SECTIONS: readonly { id: BottomId; label: string }[] = [
  { id: 'position', label: 'Position' },
  { id: 'pnl', label: 'P&L today' },
];

export const CLUSTER_SECONDS = [1, 5, 15, 30, 60, 300] as const;
/** "5s", "1m", "5m". */
export const clusterLabel = (s: number) => (s < 60 ? `${s}s` : `${s / 60}m`);
/** At most this many size presets in the toolbar. */
export const MAX_PRESETS = 4;
export const TICKS_PER_CANDLE = [10, 25, 50, 100] as const;
export const MIN_ROW_HEIGHT = 10;
export const MAX_ROW_HEIGHT = 34;

export interface ScalperConfig {
  /** Order size in the base currency (contracts on derivatives). */
  quantity: number;
  /** Price step in ticks; null picks one from the book. */
  stepMultiplier: number | null;
  /** Row height in px, the same in every pane. */
  rowHeight: number;
  /** Length of a cluster candle, s. */
  clusterSeconds: (typeof CLUSTER_SECONDS)[number];
  /** Prints per tick candle (the Ticks and Bubbles panes). */
  ticksPerCandle: (typeof TICKS_PER_CANDLE)[number];
  /** The tape hides prints under this size; 0 shows all. */
  volumeFilter: number;
  /** Order sizes one click away in the toolbar, at most MAX_PRESETS. */
  presets: number[];
  /** Book and cluster volumes as 2.2K, 25.1K; off: every digit. */
  compactSizes: boolean;
  showHeader: boolean;
  showBottomBar: boolean;
  bottom: Record<BottomId, boolean>;
  layout: PaneLayout;
}

export const SCALPER_DEFAULTS: ScalperConfig = {
  quantity: 0.001,
  stepMultiplier: null,
  rowHeight: 18,
  clusterSeconds: 60,
  ticksPerCandle: 25,
  volumeFilter: 0,
  presets: [],
  compactSizes: true,
  showHeader: true,
  showBottomBar: true,
  bottom: { position: true, pnl: true },
  layout: defaultLayout(),
};

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function readScalperConfig(raw: Readonly<Record<string, unknown>> | null | undefined): ScalperConfig {
  const r = raw ?? {};
  const d = SCALPER_DEFAULTS;
  const h = r.rowHeight;
  const b = r.bottom && typeof r.bottom === 'object' ? (r.bottom as Record<string, unknown>) : {};
  const flag = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  return {
    quantity: positive(r.quantity) ? r.quantity : d.quantity,
    stepMultiplier: (GROUP_MULTIPLIERS as readonly unknown[]).includes(r.stepMultiplier) ? (r.stepMultiplier as number) : null,
    rowHeight: typeof h === 'number' && Number.isInteger(h) && h >= MIN_ROW_HEIGHT && h <= MAX_ROW_HEIGHT ? h : d.rowHeight,
    clusterSeconds: (CLUSTER_SECONDS as readonly unknown[]).includes(r.clusterSeconds) ? (r.clusterSeconds as ScalperConfig['clusterSeconds']) : d.clusterSeconds,
    ticksPerCandle: (TICKS_PER_CANDLE as readonly unknown[]).includes(r.ticksPerCandle) ? (r.ticksPerCandle as ScalperConfig['ticksPerCandle']) : d.ticksPerCandle,
    volumeFilter: typeof r.volumeFilter === 'number' && Number.isFinite(r.volumeFilter) && r.volumeFilter >= 0 ? r.volumeFilter : d.volumeFilter,
    presets: Array.isArray(r.presets) ? Array.from(new Set(r.presets.filter(positive))).slice(0, MAX_PRESETS) : d.presets,
    compactSizes: flag(r.compactSizes, d.compactSizes),
    showHeader: flag(r.showHeader, d.showHeader),
    showBottomBar: flag(r.showBottomBar, d.showBottomBar),
    bottom: { position: flag(b.position, d.bottom.position), pnl: flag(b.pnl, d.bottom.pnl) },
    layout: readLayout(r.layout),
  };
}
