import type { Order, Position } from '@profitmaker/types/contract';
import { outcomeUnknown } from '../server/unknownOutcome';
import { cancelAllOrders, placeOrder, type TradeTarget, type Trader } from './orders';

/**
 * Cancel all and flatten (the DOM Ladder and Scalper emergency key). A cancel
 * answer is a request, not the final state: an order may fill on the way. So
 * the close size is taken only from account snapshots read again until three
 * in a row agree with no open order left, and after the close the position is
 * read the same way until it is flat. Spot has no position to read: there the
 * key only cancels.
 */

export interface FlattenResult {
  ok: boolean;
  /** Orders the exchange canceled. */
  canceled: number;
  /** Contracts the close order was for; 0 when the position was already flat. */
  flattened: number;
  /** Why the result is not confirmed. */
  message?: string;
}

export interface FlattenOptions {
  attempts?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const STABLE_SNAPSHOTS = 3;

/** The one open position of the symbol, or null when flat. Hedge mode (two) is refused. */
export function openPosition(rows: readonly Position[], symbol: string): Position | null {
  const open = rows.filter((p) => p.symbol === symbol && p.contracts > 0);
  if (open.length > 1) throw new Error('Two open positions of one symbol (hedge mode): flatten them on the exchange.');
  return open[0] ?? null;
}

async function snapshot(t: Trader, target: TradeTarget): Promise<{ orders: Order[]; position: Position | null }> {
  const scope = { account_id: target.account_id, exchange: target.exchange, market: target.market };
  const [o, p] = await Promise.all([
    t.bus.query('account.orders', { ...scope, symbol: target.symbol, status: 'open' }),
    t.bus.query('account.positions', { ...scope, symbols: [target.symbol] }),
  ]);
  return { orders: o.orders.filter((x) => x.symbol === target.symbol && x.status === 'open'), position: openPosition(p.positions, target.symbol) };
}

/** Snapshots until STABLE_SNAPSHOTS in a row have no open order (and no position when flat is required) and agree. */
async function settle(t: Trader, target: TradeTarget, requireFlat: boolean, opts: Required<FlattenOptions>): Promise<Position | null> {
  let stable = 0;
  let previous: string | null = null;
  let lastError: unknown;
  for (let attempt = 0; attempt < opts.attempts; attempt++) {
    try {
      const s = await snapshot(t, target);
      const key = s.position ? `${s.position.side}:${s.position.contracts}` : 'flat';
      if (s.orders.length === 0 && (!requireFlat || !s.position)) {
        stable = key === previous ? stable + 1 : 1;
        previous = key;
        if (stable >= STABLE_SNAPSHOTS) return s.position;
      } else {
        stable = 0;
        previous = null;
      }
      lastError = undefined;
    } catch (err) {
      stable = 0;
      previous = null;
      lastError = err;
    }
    if (attempt + 1 < opts.attempts) await opts.sleep(opts.intervalMs);
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error(requireFlat ? 'The position did not read flat in time.' : 'Open orders did not clear in time: no close order was sent.');
}

export async function cancelAndFlatten(t: Trader, target: TradeTarget, options: FlattenOptions = {}): Promise<FlattenResult> {
  const opts: Required<FlattenOptions> = {
    attempts: options.attempts ?? 12,
    intervalMs: options.intervalMs ?? 250,
    sleep: options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
  const scope = { account_id: target.account_id, exchange: target.exchange, market: target.market, symbol: target.symbol };
  // On derivatives a refused cancel may be an order that filled meanwhile: the
  // snapshots decide. On spot the cancel answer is all there is to report.
  let canceled = 0;
  let cancelError: string | null = null;
  try {
    const r = await cancelAllOrders(t, scope);
    canceled = r.canceled.length;
    if (r.failed.length) cancelError = `${r.failed.length} orders not canceled: ${r.failed[0]!.message}`;
  } catch (err) {
    cancelError = err instanceof Error ? err.message : String(err);
  }
  if (target.market === 'spot') return cancelError ? { ok: false, canceled, flattened: 0, message: cancelError } : { ok: true, canceled, flattened: 0 };

  let position: Position | null;
  try {
    position = await settle(t, target, false, opts);
  } catch (err) {
    return { ok: false, canceled, flattened: 0, message: err instanceof Error ? err.message : String(err) };
  }
  if (!position) return { ok: true, canceled, flattened: 0 };

  try {
    await placeOrder(t, { ...scope, side: position.side === 'long' ? 'sell' : 'buy', type: 'market', amount: position.contracts, reduce_only: true });
  } catch (err) {
    return { ok: false, canceled, flattened: 0, message: `The close order was ${outcomeUnknown(err) ? 'not confirmed' : 'refused'}: ${err instanceof Error ? err.message : String(err)}` };
  }
  try {
    await settle(t, target, true, opts);
  } catch (err) {
    return { ok: false, canceled, flattened: position.contracts, message: `Close order sent, the final state is unknown: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true, canceled, flattened: position.contracts };
}
