import { describe, expect, test } from 'bun:test';
import { US_PER_DAY, US_PER_MINUTE, US_PER_SECOND, frozenClock } from '../src/clock';
import { snap } from '../src/market-data';
import type { PaperAccount } from '../src/paper';
import { DemoVenue } from '../src/venue';
import { NOW, expectError, near } from './helpers';

const SPOT = 'BTC/USDT';
const PERP = 'BTC/USDT:USDT';
const T0 = NOW - 2 * US_PER_DAY;

function make(): PaperAccount {
  return new DemoVenue({ seed: 7, clock: frozenClock(NOW), history: false }).account('binance', 'key-1');
}

/** The first whole second after t0, up to a day later, where the bid is at or above (or the ask at or below) a level. */
function firstReach(account: PaperAccount, symbol: string, above: boolean, level: number, t0 = T0): number {
  const market = account.data.market(symbol, t0);
  for (let t = t0 + US_PER_SECOND; t <= t0 + US_PER_DAY; t += US_PER_SECOND) {
    const best = account.data.bestPrices(market, t);
    if (above ? best.bid >= level : best.ask <= level) return t;
  }
  throw new Error('the market never reached ' + level);
}

/** A level the market reaches within the next hours, above (or below) where it is at t0. */
function levelAhead(account: PaperAccount, symbol: string, above: boolean, t0 = T0): number {
  const market = account.data.market(symbol, t0);
  let extreme = above ? 0 : Number.POSITIVE_INFINITY;
  for (let t = t0 + US_PER_MINUTE; t <= t0 + 6 * 60 * US_PER_MINUTE; t += US_PER_MINUTE) {
    const best = account.data.bestPrices(market, t);
    extreme = above ? Math.max(extreme, best.bid) : Math.min(extreme, best.ask);
  }
  const now = account.data.bestPrices(market, t0);
  const level = snap(above ? (now.ask + extreme) / 2 : (now.bid + extreme) / 2, market.priceDecimals);
  expect(above ? level > now.ask : level < now.bid).toBe(true);
  return level;
}

describe('trigger orders', () => {
  test('a buy stop waits off the book and buys at the ask once the market rises to it', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000, T0);
    const level = levelAhead(account, SPOT, true);
    const order = account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, triggerPrice: level }, T0);
    expect(order).toMatchObject({ status: 'open', triggerPrice: level, triggerDirection: 'above', filled: 0 });
    // Nothing is locked while it waits.
    near(account.balance('spot', T0).USDT!.used, 0);
    const fires = firstReach(account, SPOT, true, level);
    expect(account.order(order.id, SPOT, fires - US_PER_SECOND).status).toBe('open');
    const done = account.order(order.id, SPOT, fires);
    expect(done).toMatchObject({ status: 'closed', filled: 0.1, triggeredTsUs: fires });
    near(done.average!, account.data.bestPrices(account.data.market(SPOT), fires).ask);
    expect(account.myTrades({ symbol: SPOT })[0]).toMatchObject({ takerOrMaker: 'taker', tsUs: fires });
  });

  test('fires on the same second however often the account is read', () => {
    const run = (step: number) => {
      const account = make();
      account.deposit('spot', 'USDT', 1_000_000, T0);
      const level = levelAhead(account, SPOT, false);
      account.deposit('spot', 'BTC', 1, T0);
      const order = account.createOrder({ symbol: SPOT, type: 'market', side: 'sell', amount: 0.2, triggerPrice: level }, T0);
      for (let t = T0; t < T0 + 7 * 60 * US_PER_MINUTE; t += step) account.balance('spot', t);
      return account.order(order.id, SPOT, T0 + 7 * 60 * US_PER_MINUTE);
    };
    const once = run(7 * 60 * US_PER_MINUTE);
    expect(once.status).toBe('closed');
    expect(run(13 * US_PER_SECOND)).toEqual(once);
  });

  test('a fired stop-limit rests at its price when it does not cross', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000, T0);
    const level = levelAhead(account, SPOT, true);
    const limit = snap(level * 0.98, account.data.market(SPOT).priceDecimals);
    const order = account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.1, price: limit, triggerPrice: level, triggerDirection: 'above' }, T0);
    const fires = firstReach(account, SPOT, true, level);
    const after = account.order(order.id, SPOT, fires);
    expect(after.triggeredTsUs).toBe(fires);
    expect(after.status === 'open' || after.status === 'closed').toBe(true);
    if (after.status === 'open') near(account.balance('spot', fires).USDT!.used, 0.1 * limit * (1 + account.data.market(SPOT).maker));
  });

  test('refuses a level the market already reached, post-only and legs on a trigger; cancels one that waits', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000, T0);
    const best = account.data.bestPrices(account.data.market(SPOT), T0);
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, triggerPrice: best.bid, triggerDirection: 'above' }, T0), 'InvalidOrder');
    expectError(() => account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.1, price: best.bid, postOnly: true, triggerPrice: best.ask * 1.1 }, T0), 'InvalidOrder');
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, triggerPrice: best.ask * 1.1, takeProfitPrice: best.ask * 1.2 }, T0), 'NotSupported');
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, triggerPrice: best.ask * 1.1, triggerDirection: 'up' }, T0), 'BadRequest');
    const order = account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, triggerPrice: snap(best.ask * 1.1, 2) }, T0);
    expect(account.openOrders({ symbol: SPOT }, T0).map((o) => o.id)).toEqual([order.id]);
    expect(account.cancelOrder(order.id, SPOT, T0).status).toBe('canceled');
    expect(account.openOrders({ symbol: SPOT }, T0)).toHaveLength(0);
  });
});

describe('take profit and stop loss attached to an entry', () => {
  test('a market buy gets both for what filled; the first to fire cancels the other', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000, T0);
    const tp = levelAhead(account, SPOT, true);
    const best = account.data.bestPrices(account.data.market(SPOT), T0);
    const sl = snap(best.bid * 0.8, 2);
    const entry = account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.3, takeProfitPrice: tp, stopLossPrice: sl }, T0);
    expect(entry).toMatchObject({ status: 'closed', takeProfitPrice: tp, stopLossPrice: sl });
    const legs = account.openOrders({ symbol: SPOT }, T0);
    expect(legs.map((o) => [o.side, o.amount, o.triggerPrice, o.triggerDirection])).toEqual([
      ['sell', 0.3, tp, 'above'],
      ['sell', 0.3, sl, 'below'],
    ]);
    const fires = firstReach(account, SPOT, true, tp);
    const [tpLeg, slLeg] = legs;
    expect(account.order(tpLeg!.id, SPOT, fires)).toMatchObject({ status: 'closed', filled: 0.3, triggeredTsUs: fires });
    expect(account.order(slLeg!.id, SPOT, fires).status).toBe('canceled');
    near(account.balance('spot', fires).BTC?.total ?? 0, 0);
  });

  test('levels on the wrong side of the entry are refused before anything is placed', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000, T0);
    const best = account.data.bestPrices(account.data.market(SPOT), T0);
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, takeProfitPrice: best.bid * 0.9 }, T0), 'InvalidOrder');
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, stopLossPrice: best.ask * 1.1 }, T0), 'InvalidOrder');
    expect(account.orders({}, T0)).toHaveLength(0);
  });

  test('on a contract the legs are reduce-only and close the position', () => {
    const account = make();
    account.deposit('future', 'USDT', 1_000_000, T0);
    const sl = levelAhead(account, PERP, false);
    const best = account.data.bestPrices(account.data.market(PERP), T0);
    account.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 2, stopLossPrice: sl, takeProfitPrice: snap(best.ask * 1.5, 1) }, T0);
    const legs = account.openOrders({ symbol: PERP }, T0);
    expect(legs.every((o) => o.reduceOnly && o.side === 'sell' && o.amount === 2)).toBe(true);
    const fires = firstReach(account, PERP, false, sl);
    expect(account.positions([PERP], fires)).toHaveLength(0);
    expect(account.openOrders({ symbol: PERP }, fires)).toHaveLength(0);
  });

  test('a resting limit entry gets its legs when it fills', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000, T0);
    const price = levelAhead(account, SPOT, false);
    const entry = account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.1, price, takeProfitPrice: snap(price * 1.5, 2), stopLossPrice: snap(price * 0.5, 2) }, T0);
    expect(account.openOrders({ symbol: SPOT }, T0).map((o) => o.id)).toEqual([entry.id]);
    const fills = firstReach(account, SPOT, false, price);
    const open = account.openOrders({ symbol: SPOT }, fills);
    expect(account.order(entry.id, SPOT, fills).status).toBe('closed');
    expect(open.map((o) => o.triggerDirection)).toEqual(['above', 'below']);
  });
});
