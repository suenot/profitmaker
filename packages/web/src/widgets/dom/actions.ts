import { createSignal } from 'solid-js';
import type { Position } from '@profitmaker/types/contract';
import { outcomeUnknown } from '../../server/unknownOutcome';
import { cancelConditionals } from '../../trading/conditionals';
import { cancelAndFlatten } from '../../trading/flatten';
import { TRADE_BLOCK_NOTICE, cancelAllOrders, cancelOrder, placeOrder, type TradeBlock, type TradeTarget } from '../../trading/orders';
import type { WidgetEnv } from '../env';
import { formatSize } from '../format';

type Side = 'buy' | 'sell';

/**
 * The trading actions of the DOM Ladder and the Scalper: limit and market
 * orders, a cancel per row (own orders and the server's conditional orders on
 * it), cancel all, close and the emergency flatten. Actions lock by action and
 * price (a repeat of the same price and side is ignored, while another price or
 * row can still be sent), and the emergency key has a lock of its own, so a
 * hanging order request cannot hold it back. Each action leaves a line in
 * `status`, including a click ignored because the same action is already in
 * flight; a failure is also a notice.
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
}) {
  const trader = { bus: o.env.bus, data: o.env.data };
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal<string | null>(null);
  const locks = new Set<string>();

  const notifyBlocked = () => {
    const b = o.blocked() ?? 'account';
    o.env.notify({ type: 'warning', title: TRADE_BLOCK_NOTICE[b].title, message: TRADE_BLOCK_NOTICE[b].hint });
  };

  async function act(what: string, run: (t: TradeTarget) => Promise<string>, lock: string) {
    const t = o.target();
    if (!t) return notifyBlocked();
    if (locks.has(lock)) {
      setStatus(`${what} is already in progress.`);
      return;
    }
    locks.add(lock);
    setBusy(true);
    try {
      setStatus(await run(t));
    } catch (err) {
      const title = `${what} ${outcomeUnknown(err) ? 'not confirmed' : 'failed'}`;
      setStatus(title);
      o.env.notify({ type: 'error', title, message: err instanceof Error ? err.message : String(err) });
    } finally {
      locks.delete(lock);
      setBusy(locks.size > 0);
    }
  }

  const place = (side: Side, type: 'limit' | 'market', at?: number) =>
    act(
      `${side === 'buy' ? 'Buy' : 'Sell'} ${type}`,
      async (t) => {
        const amount = o.quantity();
        if (!(amount > 0)) throw new Error('Set a positive quantity first.');
        const r = await placeOrder(trader, { ...t, side, type, amount, ...(type === 'limit' && at !== undefined ? { price: at } : {}) });
        return `${side} ${type} ${formatSize(amount)}${at !== undefined ? ` @ ${o.price(at)}` : ''}: ${r.status}`;
      },
      `place:${side}:${type}:${at ?? 'market'}`,
    );

  /** Cancels the orders of a row: exchange orders by id and conditional orders the server keeps. */
  const cancelRow = (ids: readonly string[], conditionalIds: readonly string[] = []) =>
    act(
      'Cancel',
      async (t) => {
        const failed: string[] = [];
        for (const id of ids) {
          try {
            await cancelOrder(trader, { account_id: t.account_id, exchange: t.exchange, market: t.market, symbol: t.symbol, order_id: id });
          } catch (err) {
            failed.push(err instanceof Error ? err.message : String(err));
          }
        }
        if (conditionalIds.length) failed.push(...(await cancelConditionals(o.env.bus, conditionalIds)).failed);
        const total = ids.length + conditionalIds.length;
        if (failed.length === total) throw new Error(failed[0] ?? 'Not canceled.');
        if (failed.length) o.env.notify({ type: 'error', title: `${failed.length} of ${total} not canceled`, message: failed[0] });
        return `${total - failed.length} canceled`;
      },
      `cancel:${[...new Set([...ids, ...conditionalIds])].sort().join('|')}`,
    );

  const cancelAll = () =>
    act(
      'Cancel all',
      async (t) => {
        const r = await cancelAllOrders(trader, t);
        if (r.failed.length) o.env.notify({ type: 'error', title: `${r.failed.length} orders not canceled`, message: r.failed[0]?.message });
        return `${r.canceled.length} canceled`;
      },
      'cancel-all',
    );

  const closePosition = () =>
    act(
      'Close',
      async (t) => {
        if (t.market === 'spot') return 'spot: no position to close';
        const p = o.position();
        if (!p) return 'flat: nothing to close';
        await placeOrder(trader, { ...t, side: p.side === 'long' ? 'sell' : 'buy', type: 'market', amount: p.contracts, reduce_only: true });
        return `close ${formatSize(p.contracts)}: sent`;
      },
      'close',
    );

  const flatten = () =>
    act(
      'Flatten',
      async (t) => {
        const r = await cancelAndFlatten(trader, t);
        if (!r.ok) throw new Error(r.message ?? 'The final state is unknown.');
        return r.flattened ? `${r.canceled} canceled, ${formatSize(r.flattened)} closed` : `${r.canceled} canceled, flat`;
      },
      'emergency',
    );

  return { busy, status, place, cancelRow, cancelAll, closePosition, flatten };
}
