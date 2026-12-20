import { createMemo, createSignal, onCleanup } from 'solid-js';
import type { BookLevel } from '@profitmaker/types/contract';
import { TICK_SAMPLE_LEVELS, bookTickSize, stepDecimals } from '../orderbook/book';
import { autoMultiplier, midIndex, stepMultiplier } from './ladder';

export type Follow = 'auto' | 'locked' | 'manual';

/** Wheel distance (px of deltaY) for one step of the grouping or the row height. */
export const WHEEL_NOTCH = 40;
/** Config writes from the wheel wait for it to rest. */
export const WHEEL_SAVE_MS = 400;

/**
 * The price grid of the DOM Ladder and the Scalper: rows on multiples of the
 * instrument tick, the grouping (automatic from the first book, or the
 * user's), the row height, the row in the middle (the market's, or where the
 * user locked or panned it) and the wheel. Create it in a component.
 */
export function createPriceGrid(o: {
  /** Changes when the instrument does: the tick and the automatic grouping start over. */
  instKey: () => string;
  book: () => { bids: readonly BookLevel[]; asks: readonly BookLevel[] } | null;
  saved: () => { stepMultiplier: number | null; rowHeight: number };
  save: (patch: { stepMultiplier?: number | null; rowHeight?: number }) => void;
  rowHeights: { min: number; max: number };
}) {
  // The tick only shrinks as finer gaps show up, per instrument, so rows do not jump.
  let tickState: { key: string; tick: number } | null = null;
  const tick = createMemo((): number | undefined => {
    const key = o.instKey();
    const b = o.book();
    if (!key) return undefined;
    const prev = tickState?.key === key ? tickState.tick : undefined;
    if (!b) return prev;
    const prices = [...b.bids.slice(0, TICK_SAMPLE_LEVELS), ...b.asks.slice(0, TICK_SAMPLE_LEVELS)].map((l) => l[0]);
    if (prices.length === 0) return prev;
    const next = bookTickSize(prices, prev);
    tickState = { key, tick: next };
    return next;
  });
  // The automatic grouping is picked once per instrument, from the first book.
  let autoState: { key: string; multiplier: number } | null = null;
  const autoStep = createMemo((): number | undefined => {
    const key = o.instKey();
    if (autoState?.key === key) return autoState.multiplier;
    const t = tick();
    const b = o.book();
    if (!t || !b || (b.bids.length === 0 && b.asks.length === 0)) return undefined;
    autoState = { key, multiplier: autoMultiplier(t, b.bids, b.asks) };
    return autoState.multiplier;
  });
  // Wheel changes show at once and reach the config when the wheel rests.
  const [ownMultiplier, setOwnMultiplier] = createSignal<number | null>(() => o.saved().stepMultiplier);
  const [rowHeight, setRowHeight] = createSignal(() => o.saved().rowHeight);
  const multiplier = () => ownMultiplier() ?? autoStep() ?? 1;
  const step = createMemo(() => {
    const t = tick();
    return t ? Number((t * multiplier()).toPrecision(12)) : 0;
  });
  const decimals = () => stepDecimals(step() || 1);

  const [follow, setFollow] = createSignal<Follow>('auto');
  /** The price in the middle while the grid does not follow the market. */
  const [anchor, setAnchor] = createSignal<number | null>(null);
  const mid = createMemo(() => {
    const b = o.book();
    const s = step();
    return b && s ? midIndex(b.bids, b.asks, s) : null;
  });
  const center = () => {
    const s = step();
    const a = anchor();
    return follow() !== 'auto' && a !== null && s ? Math.round(a / s) : mid();
  };
  const centerPrice = () => {
    const c = center();
    return c === null ? null : c * step();
  };
  const toggleFollow = () => {
    if (follow() === 'auto') {
      setAnchor(centerPrice());
      setFollow('locked');
    } else {
      setAnchor(null);
      setFollow('auto');
    }
  };
  const snap = () => {
    setAnchor(null);
    setFollow('auto');
  };
  /** A grouping picked from the list: saved at once. */
  const chooseMultiplier = (m: number | null) => {
    setOwnMultiplier(m);
    o.save({ stepMultiplier: m });
  };

  let acc = { step: 0, height: 0, pan: 0 };
  let save: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(save));
  const saveLater = () => {
    clearTimeout(save);
    save = setTimeout(() => o.save({ stepMultiplier: ownMultiplier(), rowHeight: rowHeight() }), WHEEL_SAVE_MS);
  };
  /** Wheel pans, Shift+wheel changes the row height, Ctrl+wheel the step. Attach it as a non-passive listener. */
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // Shift+wheel scrolls sideways on macOS: the delta comes in deltaX.
    const d = e.deltaY || e.deltaX;
    if (e.ctrlKey || e.metaKey) {
      acc.step += d;
      if (Math.abs(acc.step) < WHEEL_NOTCH) return;
      setOwnMultiplier(stepMultiplier(multiplier(), acc.step < 0 ? 1 : -1));
      acc = { ...acc, step: 0 };
      saveLater();
    } else if (e.shiftKey) {
      acc.height += d;
      if (Math.abs(acc.height) < WHEEL_NOTCH) return;
      setRowHeight((h) => Math.min(o.rowHeights.max, Math.max(o.rowHeights.min, h + (acc.height < 0 ? 1 : -1))));
      acc = { ...acc, height: 0 };
      saveLater();
    } else {
      const c = centerPrice();
      if (c === null) return;
      acc.pan += d;
      const rows = Math.trunc(acc.pan / rowHeight());
      if (!rows) return;
      acc.pan -= rows * rowHeight();
      setAnchor((anchor() ?? c) - rows * step());
      if (follow() === 'auto') setFollow('manual');
    }
  };

  return { tick, autoStep, ownMultiplier, chooseMultiplier, multiplier, step, decimals, rowHeight, follow, mid, center, centerPrice, toggleFollow, snap, onWheel };
}

export type PriceGrid = ReturnType<typeof createPriceGrid>;
