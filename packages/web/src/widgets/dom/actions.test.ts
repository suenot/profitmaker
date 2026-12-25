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

function setup(over: { position?: () => Position | null } = {}) {
  const notify = vi.fn();
  let at: TradeTarget | null = target;
  const actions = createTradeActions({
    env: { bus: {} as WidgetEnv['bus'], data: {} as WidgetEnv['data'], notify },
    target: () => at,
    blocked: () => null,
    quantity: () => 0.01,
    price: (p) => String(p),
    position: over.position ?? (() => null),
  });
  return { actions, notify, setTarget: (next: TradeTarget | null) => (at = next) };
}

beforeEach(() => {
  vi.clearAllMocks();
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
    expect(actions.status()).toBe('Buy limit is already in progress.');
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
});
