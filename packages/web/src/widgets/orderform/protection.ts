import { levelAtDistance, type CommandInput } from '@profitmaker/types/contract';
import { isStep, roundToStep, type RoundingMode } from '../../trading/orderMath';
import { readSteps, type StepDraft } from '../../trading/steps';
import type { Rules, Side } from './model';

/**
 * Take profit, stop loss and trailing stop attached to an entry: conditional
 * orders the server keeps and fires (contract 1.8.0). They close what the
 * entry opened: the opposite side, the same amount, reduce-only on
 * derivatives, one OCO group, so the first to fire cancels the rest. By time,
 * the server moves the level itself, counted from the fill (contract 1.25.0).
 */

export type LevelUnit = 'price' | 'percent';
export type StopMode = 'fixed' | 'trailing';

export interface ProtectionDraft {
  /** steps: the distance by time, in place of the value. */
  tp: { on: boolean; unit: LevelUnit; value: number | undefined; steps?: readonly StepDraft[] | undefined };
  sl: { on: boolean; mode: StopMode; unit: LevelUnit; value: number | undefined; steps?: readonly StepDraft[] | undefined };
}

export const NO_PROTECTION: ProtectionDraft = {
  tp: { on: false, unit: 'percent', value: undefined },
  sl: { on: false, mode: 'fixed', unit: 'percent', value: undefined },
};

export type ProtectionOrder = Omit<CommandInput<'conditional.create'>, 'account_id' | 'exchange' | 'market' | 'symbol' | 'provider'>;

export interface ProtectionPlan {
  orders: ProtectionOrder[];
  /** The levels as prices, for the form to show (trailing: the level at the entry price). */
  tpPrice: number | null;
  slPrice: number | null;
  /** Where the last step puts them; null without steps. */
  tpLast: number | null;
  slLast: number | null;
}

const round = (p: number, r: Rules, mode: RoundingMode) => {
  try {
    return isStep(r.priceStep) ? roundToStep(p, r.priceStep, mode) : p;
  } catch {
    return p;
  }
};

/**
 * The conditional orders protecting an entry of `side` and `amount` at about
 * `entry` (the price it fills at). An error names what is wrong: a take
 * profit on the losing side of the entry, a stop on the winning side, a
 * percent out of range.
 */
export function protectionPlan(side: Side, amount: number, entry: number, d: ProtectionDraft, r: Rules, group: string): ProtectionPlan | { error: string } {
  const long = side === 'buy';
  const exit: Side = long ? 'sell' : 'buy';
  const orders: ProtectionOrder[] = [];
  let tpPrice: number | null = null;
  let slPrice: number | null = null;
  let tpLast: number | null = null;
  let slLast: number | null = null;
  const base = { side: exit, amount, order_type: 'market' as const, reduce_only: r.contract };

  /** The order of a level that changes with time, with where its first and last step put it. */
  const timed = (kind: 'take_profit' | 'stop_loss' | 'trailing_stop', rows: readonly StepDraft[]) => {
    const steps = readSteps(rows);
    const label = { take_profit: 'Take profit', stop_loss: 'Stop loss', trailing_stop: 'Trailing stop' }[kind];
    if ('error' in steps) return { error: `${label}: ${steps.error}` };
    const widest = Math.max(...steps.map((s) => s.percent));
    if (kind === 'trailing_stop' && widest > 50) return { error: 'A trail is at most 50%' };
    if (kind === 'stop_loss' && widest >= 100) return { error: 'The stop loss must be under 100%' };
    if (kind === 'take_profit' && widest >= (long ? 1000 : 100)) return { error: 'The take profit is too far' };
    const at = (percent: number) => round(levelAtDistance(kind === 'take_profit' ? kind : 'stop_loss', exit, entry, percent), r, 'nearest');
    orders.push({ ...base, kind, steps, ...(kind === 'trailing_stop' ? {} : { entry_price: entry }) });
    return { first: at(steps[0]!.percent), last: steps.length > 1 ? at(steps.at(-1)!.percent) : null };
  };

  if (d.tp.on && d.tp.steps) {
    const t = timed('take_profit', d.tp.steps);
    if ('error' in t) return { error: t.error! };
    tpPrice = t.first;
    tpLast = t.last;
  } else if (d.tp.on) {
    const v = d.tp.value;
    if (v === undefined || !(v > 0)) return { error: 'Enter the take profit' };
    if (d.tp.unit === 'percent' && v >= 1000) return { error: 'The take profit is too far' };
    const raw = d.tp.unit === 'percent' ? entry * (1 + ((long ? 1 : -1) * v) / 100) : v;
    tpPrice = round(raw, r, long ? 'ceil' : 'floor');
    if (long ? tpPrice <= entry : tpPrice >= entry || tpPrice <= 0) return { error: long ? 'The take profit must be above the entry' : 'The take profit must be below the entry' };
    orders.push({ ...base, kind: 'take_profit', when: long ? 'above' : 'below', trigger_price: tpPrice });
  }

  if (d.sl.on && d.sl.steps) {
    const t = timed(d.sl.mode === 'trailing' ? 'trailing_stop' : 'stop_loss', d.sl.steps);
    if ('error' in t) return { error: t.error! };
    slPrice = t.first;
    slLast = t.last;
  } else if (d.sl.on) {
    const v = d.sl.value;
    if (v === undefined || !(v > 0)) return { error: d.sl.mode === 'trailing' ? 'Enter the trail' : 'Enter the stop loss' };
    if (d.sl.mode === 'trailing') {
      if (d.sl.unit === 'percent' && v > 50) return { error: 'A trail is at most 50%' };
      const pct = d.sl.unit === 'percent' ? v : undefined;
      const amt = d.sl.unit === 'price' ? v : undefined;
      slPrice = round(long ? (pct ? entry * (1 - pct / 100) : entry - amt!) : pct ? entry * (1 + pct / 100) : entry + amt!, r, 'nearest');
      if (slPrice <= 0) return { error: 'The trail is larger than the price' };
      orders.push({ ...base, kind: 'trailing_stop', ...(pct !== undefined ? { trail_percent: pct } : { trail_amount: amt }) });
    } else {
      if (d.sl.unit === 'percent' && v >= 100) return { error: 'The stop loss must be under 100%' };
      const raw = d.sl.unit === 'percent' ? entry * (1 - ((long ? 1 : -1) * v) / 100) : v;
      slPrice = round(raw, r, long ? 'floor' : 'ceil');
      if (long ? slPrice >= entry || slPrice <= 0 : slPrice <= entry) return { error: long ? 'The stop loss must be below the entry' : 'The stop loss must be above the entry' };
      orders.push({ ...base, kind: 'stop_loss', when: long ? 'below' : 'above', trigger_price: slPrice });
    }
  }

  if (orders.length > 1) for (const o of orders) o.oco_group = group;
  return { orders, tpPrice, slPrice, tpLast, slLast };
}

/**
 * A trigger entry (Stop order type): fires when the price reaches the level
 * from where it is now. The direction comes from the level as typed, and the
 * level rounds away from the price, so rounding never puts it on the other
 * side and fires it at once.
 */
export function triggerOrder(side: Side, amount: number, typed: number, live: number, r: Rules, reduceOnly = false): ProtectionOrder {
  const when = typed >= live ? 'above' : 'below';
  return { side, amount, kind: 'trigger', when, trigger_price: round(typed, r, when === 'above' ? 'ceil' : 'floor'), order_type: 'market', reduce_only: r.contract && reduceOnly };
}
