import { createSignal } from 'solid-js';
import type { Position } from '@profitmaker/types/contract';
import { outcomeUnknown } from '../../server/unknownOutcome';
import { cancelConditionals } from '../../trading/conditionals';
import { cancelAndFlatten } from '../../trading/flatten';
import { TRADE_BLOCK_NOTICE, cancelAllOrders, cancelOrder, placeOrder, type TradeBlock, type TradeTarget } from '../../trading/orders';
import type { WidgetEnv } from '../env';
import { formatSize } from '../format';
import type { OrderLeverage } from '../leverage';

type Side = 'buy' | 'sell';

/**
 * The trading actions of the DOM Ladder and the Scalper: limit and market
 * orders, a cancel per row (own orders and the server's conditional orders on
 * it), cancel all, close and the emergency flatten.
 *
 * Only a repeat waits for the action in flight: the same side, type and price
 * on the same instrument, or the cancel of an order that is being canceled.
 * Another price, another row and the emergency key go out at once, so a hanging
 * request cannot hold them back. Cancel all, close and flatten act on what the
 * exchange has already taken, so with an order still on its way they say that
 * in their line.
 *
 * Each action leaves a line in `status`, an ignored repeat included; a failure
 * is also a notice.
 */
export function createTradeActions(o: {
  env: Pick<WidgetEnv, 'bus' | 'data' | 'notify'>;
  target: () => TradeTarget | null;
  blocked: () => TradeBlock | null;
  quantity: () => number;
  /** A price as the widget shows it. */
  price: (p: number) => string;
  /** The open position of the symbol (derivatives), or null when flat. */
  position: () => Position | null;
  /** What an entry carries on exchanges where each order names its leverage; closing orders never carry one. */
  leverage: Pick<OrderLeverage, 'value' | 'problem'>;
}) {
  const trader = { bus: o.env.bus, data: o.env.data };
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal<string | null>(null);
  /** What is in flight, each with its instrument. */
  const locks = new Set<string>();

  const notifyBlocked = () => {
    const b = o.blocked() ?? 'account';
    o.env.notify({ type: 'warning', title: TRADE_BLOCK_NOTICE[b].title, message: TRADE_BLOCK_NOTICE[b].hint });
  };

  const held = (t: TradeTarget, lock: string) => [t.account_id, t.exchange, t.market, t.symbol, lock].join(' ');

  /** Runs an action with those of its locks that are free, and ignores it as a repeat when none is. */
  async function act(what: string, run: (t: TradeTarget, free: ReadonlySet<string>) => Promise<string>, wanted: readonly string[]) {
    const t = o.target();
    if (!t) return notifyBlocked();
    const free = new Set(wanted.filter((lock) => !locks.has(held(t, lock))));
    if (!free.size) {
      setStatus(`${what} is already in progress.`);
      return;
    }
    for (const lock of free) locks.add(held(t, lock));
    setBusy(true);
    try {
      setStatus(await run(t, free));
    } catch (err) {
      const title = `${what} ${outcomeUnknown(err) ? 'not confirmed' : 'failed'}`;
      setStatus(title);
      o.env.notify({ type: 'error', title, message: err instanceof Error ? err.message : String(err) });
    } finally {
      for (const lock of free) locks.delete(held(t, lock));
      setBusy(locks.size > 0);
    }
  }

  /** Adds to a line how many orders of the instrument had no answer yet when the action began: it may have missed them. */
  async function besideEntries(t: TradeTarget, run: () => Promise<string>) {
    const n = [...locks].filter((lock) => lock.startsWith(held(t, 'place:'))).length;
    const line = await run();
    return n ? `${line}, ${n} ${n === 1 ? 'order was' : 'orders were'} still on the way` : line;
  }

  const place = (side: Side, type: 'limit' | 'market', at?: number) =>
    act(
      `${side === 'buy' ? 'Buy' : 'Sell'} ${type}${at !== undefined ? ` @ ${o.price(at)}` : ''}`,
      async (t) => {
        const amount = o.quantity();
        if (!(amount > 0)) throw new Error('Set a positive quantity first.');
        const problem = o.leverage.problem();
        if (problem) throw new Error(problem);
        const leverage = o.leverage.value();
        const r = await placeOrder(trader, { ...t, side, type, amount, ...(type === 'limit' && at !== undefined ? { price: at } : {}), ...(leverage !== undefined ? { leverage } : {}) });
        return `${side} ${type} ${formatSize(amount)}${at !== undefined ? ` @ ${o.price(at)}` : ''}${leverage !== undefined ? `, ${leverage}x` : ''}: ${r.status}`;
      },
      [`place:${side}:${type}:${at ?? ''}`],
    );

  /**
   * Cancels the orders of a row: exchange orders by id and conditional orders the server keeps.
   * A row can gain an order while its cancel is in flight, so the lock is on each order, not on the row.
   */
  const cancelRow = (ids: readonly string[], conditionalIds: readonly string[] = []) =>
    act(
      'Cancel',
      async (t, free) => {
        const orders = ids.filter((id) => free.has(`cancel:${id}`));
        const conditionals = conditionalIds.filter((id) => free.has(`cancel:${id}`));
        const failed: string[] = [];
        for (const id of orders) {
          try {
            await cancelOrder(trader, { account_id: t.account_id, exchange: t.exchange, market: t.market, symbol: t.symbol, order_id: id });
          } catch (err) {
            failed.push(err instanceof Error ? err.message : String(err));
          }
        }
        if (conditionals.length) failed.push(...(await cancelConditionals(o.env.bus, conditionals)).failed);
        const total = orders.length + conditionals.length;
        if (failed.length === total) throw new Error(failed[0] ?? 'Not canceled.');
        if (failed.length) o.env.notify({ type: 'error', title: `${failed.length} of ${total} not canceled`, message: failed[0] });
        return `${total - failed.length} canceled`;
      },
      [...ids, ...conditionalIds].map((id) => `cancel:${id}`),
    );

  const cancelAll = () =>
    act(
      'Cancel all',
      (t) =>
        besideEntries(t, async () => {
          const r = await cancelAllOrders(trader, t);
          if (r.failed.length) o.env.notify({ type: 'error', title: `${r.failed.length} orders not canceled`, message: r.failed[0]?.message });
          return `${r.canceled.length} canceled`;
        }),
      ['cancel-all'],
    );

  const closePosition = () =>
    act(
      'Close',
      (t) =>
        besideEntries(t, async () => {
          if (t.market === 'spot') return 'spot: no position to close';
          const p = o.position();
          if (!p) return 'flat: nothing to close';
          await placeOrder(trader, { ...t, side: p.side === 'long' ? 'sell' : 'buy', type: 'market', amount: p.contracts, reduce_only: true });
          return `close ${formatSize(p.contracts)}: sent`;
        }),
      ['close'],
    );

  const flatten = () =>
    act(
      'Flatten',
      (t) =>
        besideEntries(t, async () => {
          const r = await cancelAndFlatten(trader, t);
          if (!r.ok) throw new Error(r.message ?? 'The final state is unknown.');
          return r.flattened ? `${r.canceled} canceled, ${formatSize(r.flattened)} closed` : `${r.canceled} canceled, flat`;
        }),
      ['flatten'],
    );

  return { busy, status, place, cancelRow, cancelAll, closePosition, flatten };
}
