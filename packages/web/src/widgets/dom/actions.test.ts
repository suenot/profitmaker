import { flush } from 'solid-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Position } from '@profitmaker/types/contract';
import type { WidgetEnv } from '../env';
import type { TradeTarget } from '../../trading/orders';

const placeOrder = vi.fn();
const cancelOrder = vi.fn();
const cancelAllOrders = vi.fn();
const cancelConditionals = vi.fn();
const cancelAndFlatten = vi.fn();

vi.mock('../../trading/orders', () => ({
  TRADE_BLOCK_NOTICE: {
    account: { title: 'No account', hint: 'Pick an account first.' },
    instrument: { title: 'No instrument', hint: 'Pick an instrument first.' },
  },
  placeOrder: (...args: unknown[]) => placeOrder(...args),
  cancelOrder: (...args: unknown[]) => cancelOrder(...args),
  cancelAllOrders: (...args: unknown[]) => cancelAllOrders(...args),
}));
vi.mock('../../trading/conditionals', () => ({
  cancelConditionals: (...args: unknown[]) => cancelConditionals(...args),
}));
vi.mock('../../trading/flatten', () => ({
  cancelAndFlatten: (...args: unknown[]) => cancelAndFlatten(...args),
}));

const { createTradeActions } = await import('./actions');

const target: TradeTarget = { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(over: { position?: () => Position | null; leverage?: { value: () => number | undefined; problem: () => string | null } } = {}) {
  const notify = vi.fn();
  let at: TradeTarget | null = target;
  const actions = createTradeActions({
    env: { bus: {} as WidgetEnv['bus'], data: {} as WidgetEnv['data'], notify },
    target: () => at,
    blocked: () => null,
    quantity: () => 0.01,
    price: (p) => String(p),
    position: over.position ?? (() => null),
    leverage: over.leverage ?? { value: () => undefined, problem: () => null },
  });
  return { actions, notify, setTarget: (next: TradeTarget | null) => (at = next) };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('DOM Ladder and Scalper trade actions', () => {
  it('sends orders at two different prices without waiting for the first answer', async () => {
    const first = deferred<{ status: string }>();
    const second = deferred<{ status: string }>();
    placeOrder.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { actions } = setup();

    const one = actions.place('buy', 'limit', 100);
    const two = actions.place('buy', 'limit', 101);

    expect(placeOrder).toHaveBeenCalledTimes(2);
    flush();
    expect(actions.busy()).toBe(true);
    first.resolve({ status: 'open' });
    second.resolve({ status: 'open' });
    await Promise.all([one, two]);
    flush();
    expect(actions.status()).toBe('buy limit 0.01 @ 101: open');
    expect(actions.busy()).toBe(false);
  });

  it('sends a double click at the same price and side once, and says why the second click was ignored', async () => {
    const inFlight = deferred<{ status: string }>();
    placeOrder.mockReturnValueOnce(inFlight.promise);
    const { actions } = setup();

    const first = actions.place('buy', 'limit', 100);
    const second = actions.place('buy', 'limit', 100);

    flush();
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(actions.status()).toBe('Buy limit @ 100 is already in progress.');
    inFlight.resolve({ status: 'open' });
    await Promise.all([first, second]);
    flush();
    expect(actions.status()).toBe('buy limit 0.01 @ 100: open');
    expect(actions.busy()).toBe(false);
  });

  it('does not treat the opposite side at the same price as a repeat', async () => {
    const first = deferred<{ status: string }>();
    const second = deferred<{ status: string }>();
    placeOrder.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { actions } = setup();

    const buy = actions.place('buy', 'limit', 100);
    const sell = actions.place('sell', 'limit', 100);

    expect(placeOrder).toHaveBeenCalledTimes(2);
    first.resolve({ status: 'open' });
    second.resolve({ status: 'open' });
    await Promise.all([buy, sell]);
  });

  it('cancels another row while a row cancel is already in flight', async () => {
    const first = deferred<{ id: string }>();
    const second = deferred<{ id: string }>();
    cancelOrder.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { actions } = setup();

    const one = actions.cancelRow(['o1']);
    const two = actions.cancelRow(['o2']);

    flush();
    expect(cancelOrder).toHaveBeenCalledTimes(2);
    expect(actions.busy()).toBe(true);
    first.resolve({ id: 'o1' });
    second.resolve({ id: 'o2' });
    await Promise.all([one, two]);
    flush();
    expect(actions.status()).toBe('1 canceled');
    expect(actions.busy()).toBe(false);
  });

  it('leaves out of a row cancel the orders that are already being canceled', async () => {
    const first = deferred<{ id: string }>();
    cancelOrder.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ id: 'o2' });
    const { actions, notify } = setup();

    const one = actions.cancelRow(['o1']);
    const grown = actions.cancelRow(['o1', 'o2']);
    const repeat = actions.cancelRow(['o1']);

    flush();
    expect(actions.status()).toBe('Cancel is already in progress.');
    first.resolve({ id: 'o1' });
    await Promise.all([one, grown, repeat]);
    expect(cancelOrder.mock.calls.map(([, order]) => (order as { order_id: string }).order_id)).toEqual(['o1', 'o2']);
    expect(notify).not.toHaveBeenCalled();

    cancelOrder.mockResolvedValueOnce({ id: 'o1' });
    await actions.cancelRow(['o1']);
    expect(cancelOrder).toHaveBeenCalledTimes(3);
  });

  it('cancels all at once with an order on the way, and says that it may have missed it', async () => {
    const order = deferred<{ status: string }>();
    placeOrder.mockReturnValueOnce(order.promise);
    cancelAllOrders.mockResolvedValue({ canceled: ['o1'], failed: [] });
    const { actions } = setup();

    const placed = actions.place('buy', 'limit', 100);
    await actions.cancelAll();
    flush();
    expect(actions.status()).toBe('1 canceled, 1 order was still on the way');

    order.resolve({ status: 'open' });
    await placed;
    flush();
    expect(actions.status()).toBe('buy limit 0.01 @ 100: open');

    await actions.cancelAll();
    flush();
    expect(actions.status()).toBe('1 canceled');
  });

  it('closes and flattens at once with orders on the way, and says so', async () => {
    placeOrder.mockReturnValueOnce(deferred().promise).mockReturnValueOnce(deferred().promise).mockResolvedValueOnce({ status: 'closed' });
    cancelAndFlatten.mockResolvedValueOnce({ ok: true, canceled: 2, flattened: 0 });
    const { actions, setTarget } = setup({ position: () => ({ side: 'long', contracts: 0.5 }) as Position });
    setTarget({ ...target, market: 'futures' });

    void actions.place('buy', 'limit', 100);
    void actions.place('buy', 'limit', 101);
    await actions.closePosition();
    flush();
    expect(placeOrder).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ side: 'sell', type: 'market', amount: 0.5, reduce_only: true }));
    expect(actions.status()).toBe('close 0.50: sent, 2 orders were still on the way');

    await actions.flatten();
    flush();
    expect(actions.status()).toBe('2 canceled, flat, 2 orders were still on the way');
  });

  it('does not take the same action on another instrument for a repeat', async () => {
    placeOrder.mockReturnValueOnce(deferred().promise).mockResolvedValueOnce({ status: 'closed' });
    cancelAllOrders.mockResolvedValueOnce({ canceled: [], failed: [] });
    const { actions, setTarget } = setup();

    void actions.place('buy', 'market');
    setTarget({ ...target, symbol: 'ETH/USDT' });
    await actions.place('buy', 'market');
    expect(placeOrder).toHaveBeenCalledTimes(2);

    await actions.cancelAll();
    flush();
    expect(actions.status()).toBe('0 canceled');
    expect(actions.busy()).toBe(true);
  });

  it('names the price of an order that failed, and lets it be sent again', async () => {
    placeOrder.mockRejectedValueOnce(new Error('Insufficient balance')).mockResolvedValueOnce({ status: 'open' });
    const { actions, notify } = setup();

    await actions.place('sell', 'limit', 100);
    expect(notify).toHaveBeenCalledWith({ type: 'error', title: 'Sell limit @ 100 failed', message: 'Insufficient balance' });
    await actions.place('sell', 'limit', 100);
    flush();
    expect(actions.status()).toBe('sell limit 0.01 @ 100: open');
  });

  it('sends the leverage of an entry, and nothing while the leverage has a problem', async () => {
    placeOrder.mockResolvedValue({ status: 'open' });
    let problem: string | null = null;
    const { actions } = setup({ leverage: { value: () => 5, problem: () => problem } });

    await actions.place('buy', 'limit', 100);
    flush();
    expect(placeOrder).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ leverage: 5 }));
    expect(actions.status()).toBe('buy limit 0.01 @ 100, 5x: open');

    problem = 'Set a whole leverage.';
    await actions.place('buy', 'limit', 100);
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });
});
