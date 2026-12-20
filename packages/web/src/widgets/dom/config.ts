import { GROUP_MULTIPLIERS } from '../orderbook/book';

/** What a DOM Ladder keeps in its widget config. */
export interface DomConfig {
  /** Order size in the base currency (contracts on derivatives). */
  quantity: number;
  /** Price step in ticks; null picks one from the book (`autoMultiplier`). */
  stepMultiplier: number | null;
  /** Row height in px. */
  rowHeight: number;
}

export const MIN_ROW_HEIGHT = 14;
export const MAX_ROW_HEIGHT = 34;

export const DOM_DEFAULTS: DomConfig = { quantity: 0.001, stepMultiplier: null, rowHeight: 20 };

export function readDomConfig(raw: Readonly<Record<string, unknown>> | null | undefined): DomConfig {
  const r = raw ?? {};
  const q = r.quantity;
  const m = r.stepMultiplier;
  const h = r.rowHeight;
  return {
    quantity: typeof q === 'number' && Number.isFinite(q) && q > 0 ? q : DOM_DEFAULTS.quantity,
    stepMultiplier: (GROUP_MULTIPLIERS as readonly unknown[]).includes(m) ? (m as number) : null,
    rowHeight: typeof h === 'number' && Number.isInteger(h) && h >= MIN_ROW_HEIGHT && h <= MAX_ROW_HEIGHT ? h : DOM_DEFAULTS.rowHeight,
  };
}
