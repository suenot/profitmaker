import { describe, expect, test } from 'bun:test';
import { US_PER_DAY, US_PER_HOUR, US_PER_MINUTE, US_PER_SECOND, frozenClock } from '../src/clock';
import { snap } from '../src/market-data';
import { expiryCode, quarterlyExpiriesUs } from '../src/markets';
import { ID_BASE, MAX_HISTORY, MAX_OPEN_ORDERS, MAX_SYMBOLS, nextPosition, type PaperAccount } from '../src/paper';
import { DemoVenue } from '../src/venue';
import { NOW, expectError, near } from './helpers';

const SPOT = 'BTC/USDT';
const PERP = 'BTC/USDT:USDT';

function make() {
  return new DemoVenue({ seed: 7, clock: frozenClock(NOW), history: false }).account('binance', 'key-1');
}

describe('spot orders', () => {
  test('a market buy fills at the ask and pays the taker fee in quote', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000);
    const market = account.data.market(SPOT);
    const ask = account.data.bestPrices(market, NOW).ask;
    const order = account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1 });
    expect(order.status).toBe('closed');
    expect(order.filled).toBe(0.1);
    near(order.average!, ask);
    near(order.fee.cost, order.cost * market.taker);
    const balance = account.balance('spot');
    near(balance.BTC!.total, 0.1);
    near(balance.USDT!.total, 1_000_000 - order.cost - order.fee.cost);
    const trades = account.myTrades({ symbol: SPOT });
    expect(trades).toHaveLength(1);
    expect(trades[0]!.takerOrMaker).toBe('taker');
  });

  test('a limit buy below the market rests, locks funds and cancels once', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000);
    const market = account.data.market(SPOT);
    const price = snap(account.data.bestPrices(market, NOW).bid * 0.9, market.priceDecimals, 'floor');
    const order = account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 2, price });
    expect(order.status).toBe('open');
    expect(account.openOrders({ symbol: SPOT })).toHaveLength(1);
    near(account.balance('spot').USDT!.used, 2 * price * (1 + market.maker));
    expect(account.cancelOrder(order.id, SPOT).status).toBe('canceled');
    near(account.balance('spot').USDT!.used, 0);
    expectError(() => account.cancelOrder(order.id, SPOT), 'OrderNotFound');
  });

  test('orders beyond the balance are rejected and leave no trace', () => {
    const account = make();
    account.deposit('spot', 'USDT', 100);
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 1 }), 'InsufficientFunds');
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'sell', amount: 1 }), 'InsufficientFunds');
    expect(account.ledger()).toHaveLength(1);
    expect(account.orders()).toHaveLength(0);
  });

  test('post-only that would cross is rejected; IOC that cannot fill is canceled', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000);
    const best = account.data.bestPrices(account.data.market(SPOT), NOW);
    expectError(
      () => account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.1, price: best.ask, postOnly: true }),
      'InvalidOrder',
    );
    const ioc = account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.1, price: best.bid, timeInForce: 'IOC' });
    expect(ioc.status).toBe('canceled');
    expect(ioc.filled).toBe(0);
    near(account.balance('spot').USDT!.used, 0);
  });

  test('invalid requests are rejected with ccxt error names', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1_000_000);
    expectError(() => account.createOrder({ symbol: SPOT, type: 'stop' as never, side: 'buy', amount: 0.1 }), 'NotSupported');
    expectError(() => account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.1 }), 'ArgumentsRequired');
    expectError(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 1e-9 }), 'InvalidOrder');
    expectError(
      () => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.1, reduceOnly: true }),
      'BadRequest',
    );
    expectError(() => account.createOrder({ symbol: 'BTCUSDT', type: 'market', side: 'buy', amount: 0.1 }), 'BadSymbol');
  });
});

describe('wallets', () => {
  test('transfers move free funds between wallets', () => {
    const account = make();
    account.deposit('spot', 'USDT', 1000);
    expect(account.transfer({ code: 'USDT', amount: 400, from: 'spot', to: 'future' }).status).toBe('ok');
    expect(account.walletFree('spot')).toEqual({ USDT: 600 });
    expect(account.walletFree('future')).toEqual({ USDT: 400 });
    expect(account.ledger().filter((e) => e.type === 'transfer')).toHaveLength(2);
    expect(account.transfers()).toHaveLength(1);
    expectError(() => account.transfer({ code: 'USDT', amount: 1, from: 'spot', to: 'spot' }), 'BadRequest');
    account.deposit('spot', 'BTC', 1);
    expectError(() => account.transfer({ code: 'BTC', amount: 0.5, from: 'spot', to: 'future' }), 'BadRequest');
    expectError(() => account.transfer({ code: 'USDT', amount: 601, from: 'spot', to: 'funding' }), 'InsufficientFunds');
  });
});

describe('the leverage of an order', () => {
  const buy = { symbol: PERP, type: 'market', side: 'buy', amount: 0.2 } as const;

  test('becomes the leverage of the contract', () => {
    const account = make();
    account.deposit('future', 'USDT', 100_000, NOW);
    account.createOrder({ ...buy, leverage: 4 }, NOW);
    const [position] = account.positions([PERP], NOW);
    expect(position!.leverage).toBe(4);
    near(position!.initialMargin, (0.2 * position!.entryPrice) / 4, 1e-3);
    // An order that only reduces leaves it as it is.
    account.createOrder({ ...buy, side: 'sell', amount: 0.1, reduceOnly: true, leverage: 9 }, NOW);
    expect(account.positions([PERP], NOW)[0]!.leverage).toBe(4);
  });

  test('is put back when the order is refused', () => {
    const account = make();
    account.deposit('future', 'USDT', 100, NOW);
    expectError(() => account.createOrder({ ...buy, leverage: 2 }, NOW), 'InsufficientFunds');
    expect(account.setLeverage(10, PERP, NOW)).toMatchObject({ previous: 10, unchanged: true });
    expectError(() => account.createOrder({ ...buy, leverage: 2.5 }, NOW), 'BadRequest');
    expectError(() => account.createOrder({ ...buy, symbol: SPOT, leverage: 2 }, NOW), 'BadRequest');
  });
});

describe('perpetuals', () => {
  test('leverage, a long and its reduce-only close', () => {
    const t0 = NOW - US_PER_HOUR;
    const account = make();
    const data = account.data;
    account.deposit('future', 'USDT', 100_000, t0);
    expect(account.setLeverage(5, PERP, t0)).toEqual({ symbol: PERP, leverage: 5, previous: 10, unchanged: false });
    const open = account.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 0.2 }, t0);
    expect(open.status).toBe('closed');
    const ask0 = data.bestPrices(data.market(PERP, t0), t0).ask;
    near(open.average!, ask0);
    const [position] = account.positions([PERP], t0);
    expect(position?.side).toBe('long');
    near(position!.contracts, 0.2);
    near(position!.initialMargin, (0.2 * ask0) / 5, 1e-3);
    expect(position!.liquidationPrice).toBeLessThan(ask0);

    const close = account.createOrder({ symbol: PERP, type: 'market', side: 'sell', amount: 0.2, reduceOnly: true }, NOW);
    const bid1 = data.bestPrices(data.market(PERP), NOW).bid;
    near(close.average!, bid1);
    const fills = account.myTrades({ symbol: PERP });
    expect(fills).toHaveLength(2);
    near(fills[1]!.realizedPnl!, 0.2 * (bid1 - ask0), 1e-6);
    expect(account.positions([PERP])).toHaveLength(0);
    near(account.balance('future').USDT!.total, 100_000 + 0.2 * (bid1 - ask0) - open.fee.cost - close.fee.cost);
    expectError(
      () => account.createOrder({ symbol: PERP, type: 'market', side: 'sell', amount: 0.1, reduceOnly: true }),
      'InvalidOrder',
    );
  });
});

describe('resting orders', () => {
  test('a limit buy fills as maker when the market reaches it', () => {
    const t0 = NOW - 3 * US_PER_DAY;
    const account = make();
    const data = account.data;
    const market = data.market(SPOT, t0);
    let low = Number.POSITIVE_INFINITY;
    for (let s = t0 + 15 * US_PER_MINUTE; s <= t0 + 2 * US_PER_DAY; s += 15 * US_PER_MINUTE) {
      low = Math.min(low, data.bestPrices(market, s).ask);
    }
    expect(low).toBeLessThan(data.bestPrices(market, t0).bid);
    account.deposit('spot', 'USDT', 1_000_000, t0);
    expect(account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.5, price: low }, t0).status).toBe('open');
    const [done] = account.orders({ symbol: SPOT }, NOW);
    expect(done?.status).toBe('closed');
    near(done!.average!, low);
    const [fill] = account.myTrades({ symbol: SPOT });
    expect(fill?.takerOrMaker).toBe('maker');
    expect(fill!.tsUs).toBeGreaterThan(t0);
    expect(fill!.tsUs).toBeLessThanOrEqual(t0 + 2 * US_PER_DAY);
    near(account.balance('spot').BTC!.total, 0.5);
  });
});

describe('seeded history', () => {
  for (const seed of [1, 42, 9001]) {
    for (const days of [0, 1, 30]) {
      test('seed ' + seed + ', day +' + days, () => {
        const at = NOW + days * US_PER_DAY;
        // A frozen clock repeats the history, ids included.
        const open = () => new DemoVenue({ seed, clock: frozenClock(at) }).account('binance', 'k');
        const account = open();
        const ledger = account.ledger();
        expect(open().ledger()).toEqual(ledger);
        expect(ledger.length).toBeGreaterThan(15);
        const last = new Map<string, number>();
        for (const e of ledger) {
          const key = e.wallet + ':' + e.code;
          near(e.before, last.get(key) ?? 0);
          near(e.after, e.before + (e.direction === 'in' ? e.amount : -e.amount));
          expect(e.tsUs).toBeLessThan(at);
          last.set(key, e.after);
        }
        for (const wallet of ['spot', 'funding', 'future'] as const) {
          for (const b of Object.values(account.balance(wallet))) expect(b.total).toBeGreaterThanOrEqual(-1e-9);
        }
        expect(account.transfers()).toHaveLength(2);
        expect(account.positions().map((p) => [p.symbol, p.side])).toEqual([
          ['BTC/USDT:USDT', 'long'],
          ['ETH/USDT:USDT', 'short'],
        ]);
        expect(account.openOrders().length).toBeLessThanOrEqual(1);
      });
    }
  }
});

describe('venue', () => {
  test('the same credential returns the same account', () => {
    const venue = new DemoVenue({ clock: frozenClock(NOW), history: false });
    const a = venue.account('binance', 'key-1');
    expect(venue.account('binance', 'key-1')).toBe(a);
    expect(venue.account(' Binance ', 'key-1')).toBe(a);
    expect(venue.account('binance', 'key-2')).not.toBe(a);
    expect(venue.account('bybit', 'key-1')).not.toBe(a);
  });

  test('options and exchange ids are validated', () => {
    expect(() => new DemoVenue({ seed: -1 })).toThrow(RangeError);
    expect(() => new DemoVenue({ seed: 1.5 })).toThrow(RangeError);
    expect(() => new DemoVenue({ seed: 2 ** 32 })).toThrow(RangeError);
    expect(() => new DemoVenue({ maxAccounts: 0 })).toThrow(RangeError);
    expect(() => new DemoVenue({ idBase: -1 })).toThrow(RangeError);
    expect(() => new DemoVenue({ idBase: 1.5 })).toThrow(RangeError);
    expectError(() => new DemoVenue().marketData('bad id!'), 'BadRequest');
  });

  test('the least recently used account is evicted', () => {
    const venue = new DemoVenue({ clock: frozenClock(NOW), history: false, maxAccounts: 2 });
    const a = venue.account('binance', 'a');
    const b = venue.account('binance', 'b');
    venue.account('binance', 'a');
    venue.account('binance', 'c');
    expect(venue.account('binance', 'a')).toBe(a);
    expect(venue.account('binance', 'b')).not.toBe(b);
  });

  test('findAccount finds a held account, keeps it recently used and never opens one', () => {
    const venue = new DemoVenue({ clock: frozenClock(NOW), history: false, maxAccounts: 2 });
    expect(venue.findAccount('binance', 'a')).toBeUndefined();
    const a = venue.account('binance', 'a');
    venue.account('binance', 'b');
    expect(venue.findAccount(' Binance ', 'a')).toBe(a);
    venue.account('binance', 'c');
    expect(venue.findAccount('binance', 'a')).toBe(a);
    expect(venue.findAccount('binance', 'b')).toBeUndefined();
  });
});

describe('ids', () => {
  const buy = (account: PaperAccount): number => {
    account.deposit('spot', 'USDT', 1_000, NOW);
    return Number(account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.001 }, NOW).id);
  };

  test('accounts of one venue never share ids, and a dropped account comes back with new ones', () => {
    const venue = new DemoVenue({ seed: 7, clock: frozenClock(NOW), history: false, maxAccounts: 1 });
    const a = venue.account('binance', 'a');
    const first = buy(a);
    expect(first).toBeGreaterThan(ID_BASE);
    expect(first).toBeLessThan(ID_BASE + 100);
    const second = buy(venue.account('bybit', 'b'));
    expect(second).toBeGreaterThan(first);
    const back = venue.account('binance', 'a');
    expect(back).not.toBe(a);
    expect(buy(back)).toBeGreaterThan(second);
  });

  test('a live venue counts ids from the current time', () => {
    const before = (Date.now() - 60_000) * 1000;
    const account = new DemoVenue({ seed: 7, history: false }).account('binance', 'a');
    expect(Number(account.deposit('spot', 'USDT', 1_000).id)).toBeGreaterThan(before);
  });

  test('a frozen clock repeats ids on every run', () => {
    const run = () => {
      const account = new DemoVenue({ seed: 7, clock: frozenClock(NOW), history: false }).account('binance', 'a');
      return [buy(account), buy(account), buy(account)];
    };
    const first = run();
    expect(Math.min(...first)).toBeGreaterThan(ID_BASE);
    expect(Math.max(...first)).toBeLessThan(ID_BASE + 100);
    expect(run()).toEqual(first);
  });

  test('ids past the largest safe integer stay exact and distinct', () => {
    const venue = new DemoVenue({ seed: 7, clock: frozenClock(NOW), history: false, idBase: Number.MAX_SAFE_INTEGER });
    const account = venue.account('binance', 'a');
    account.deposit('spot', 'USDT', 1_000, NOW);
    const ids = [0, 1, 2].map(() => account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.001 }, NOW).id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => BigInt(id) > BigInt(Number.MAX_SAFE_INTEGER))).toBe(true);
    for (const id of ids) expect(account.order(id, SPOT, NOW).id).toBe(id);
  });

  test('a live clock counts ids from the wall clock at start, so a restart never repeats them', async () => {
    // The market time stands still, but the clock is not frozen.
    const clock = { frozen: false, nowUs: () => NOW };
    const run = () => {
      const account = new DemoVenue({ seed: 7, clock, history: false }).account('binance', 'a');
      return [buy(account), buy(account), buy(account)];
    };
    const before = run();
    await Bun.sleep(2);
    const after = run();
    expect(Math.min(...after)).toBeGreaterThan(Math.max(...before));
  });
});

describe('contract collateral', () => {
  test('nextPosition adds at the average entry, closes and flips', () => {
    expect(nextPosition(0, 0, 2, 100)).toEqual({ size: 2, entryPrice: 100, realized: 0 });
    expect(nextPosition(2, 100, 2, 110)).toEqual({ size: 4, entryPrice: 105, realized: 0 });
    expect(nextPosition(4, 105, -1, 115)).toEqual({ size: 3, entryPrice: 105, realized: 10 });
    expect(nextPosition(3, 105, -5, 95)).toEqual({ size: -2, entryPrice: 95, realized: -30 });
    expect(nextPosition(-2, 95, 2, 90)).toEqual({ size: 0, entryPrice: 0, realized: 10 });
  });

  test('a losing position can always be closed; new exposure needs free collateral', () => {
    const t0 = NOW - 7 * US_PER_DAY;
    const probe = make();
    probe.deposit('future', 'USDT', 100_000, t0);
    probe.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 1 }, t0);
    const deposit = 100_000 - probe.available('future', 'USDT', t0) + 20;
    const account = make();
    account.deposit('future', 'USDT', deposit, t0);
    const open = account.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 1 }, t0);
    expect(account.available('future', 'USDT', t0)).toBeCloseTo(20, 6);
    let t1 = t0;
    while (account.available('future', 'USDT', t1) >= 0) {
      t1 += US_PER_MINUTE;
      if (t1 > NOW) throw new Error('the invented market never fell far enough');
    }
    expectError(() => account.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 0.1 }, t1), 'InsufficientFunds');
    expectError(() => account.createOrder({ symbol: PERP, type: 'market', side: 'sell', amount: 2 }, t1), 'InsufficientFunds');
    const part = account.createOrder({ symbol: PERP, type: 'market', side: 'sell', amount: 0.4 }, t1);
    const rest = account.createOrder({ symbol: PERP, type: 'market', side: 'sell', amount: 0.6 }, t1);
    expect([part.status, rest.status]).toEqual(['closed', 'closed']);
    expect(account.positions([PERP], t1)).toHaveLength(0);
    const realized = account.myTrades({ symbol: PERP }).reduce((sum, fill) => sum + (fill.realizedPnl ?? 0), 0);
    expect(realized).toBeLessThan(0);
    near(account.balance('future', t1).USDT!.total, deposit + realized - open.fee.cost - part.fee.cost - rest.fee.cost);
  });

  test('a resting order that would open past the collateral at fill time is canceled', () => {
    const t0 = NOW - 7 * US_PER_DAY;
    const setup = (deposit: number) => {
      const account = make();
      account.deposit('future', 'USDT', deposit, t0);
      const market = account.data.market(PERP, t0);
      const long = account.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 1 }, t0);
      const price = snap(long.average! * 0.995, market.priceDecimals);
      const order = account.createOrder({ symbol: PERP, type: 'limit', side: 'buy', amount: 1, price }, t0);
      expect(order.status).toBe('open');
      return { account, order };
    };
    const rich = setup(100_000);
    const thin = setup(100_000 - rich.account.available('future', 'USDT', t0) + 20);
    expect(thin.account.available('future', 'USDT', t0)).toBeCloseTo(20, 6);
    let t = t0;
    while (rich.account.order(rich.order.id, PERP, t).status === 'open') {
      t += US_PER_MINUTE;
      if (t > NOW) throw new Error('the invented market never reached the order');
    }
    expect(rich.account.order(rich.order.id, PERP, t).status).toBe('closed');
    const canceled = thin.account.order(thin.order.id, PERP, t);
    expect(canceled.status).toBe('canceled');
    expect(canceled.filled).toBe(0);
    expect(thin.account.myTrades({ symbol: PERP })).toHaveLength(1);
    expect(thin.account.positions([PERP], t)[0]?.contracts).toBe(1);
  });

  test('changing leverage re-prices the margin locked by resting orders', () => {
    const t0 = NOW - US_PER_HOUR;
    const account = make();
    const market = account.data.market(PERP, t0);
    const price = snap(account.data.bestPrices(market, t0).bid * 0.9, market.priceDecimals);
    const fee = price * market.maker;
    account.deposit('future', 'USDT', 100_000, t0);
    expect(account.createOrder({ symbol: PERP, type: 'limit', side: 'buy', amount: 1, price }, t0).status).toBe('open');
    near(account.available('future', 'USDT', t0), 100_000 - price / 10 - fee);
    account.setLeverage(5, PERP, t0);
    near(account.available('future', 'USDT', t0), 100_000 - price / 5 - fee);
    account.setLeverage(20, PERP, t0);
    near(account.available('future', 'USDT', t0), 100_000 - price / 20 - fee);

    const thin = make();
    thin.deposit('future', 'USDT', price / 10 + fee + 100, t0);
    thin.createOrder({ symbol: PERP, type: 'limit', side: 'buy', amount: 1, price }, t0);
    expectError(() => thin.setLeverage(2, PERP, t0), 'InsufficientFunds');
    expect(thin.leverageOf(PERP)).toBe(10);
    expect(thin.available('future', 'USDT', t0)).toBeCloseTo(100, 6);
  });
});

describe('resting order timing', () => {
  test('a resting order fills on the same second however often the account is called', () => {
    const t0 = NOW - US_PER_DAY;
    const venue = new DemoVenue({ seed: 7, clock: frozenClock(NOW), history: false });
    const once = venue.account('binance', 'once');
    const often = venue.account('binance', 'often');
    const data = once.data;
    const market = data.market(SPOT, t0);
    let low = Number.POSITIVE_INFINITY;
    let lowAt = 0;
    for (let t = t0 + US_PER_SECOND; t <= t0 + 12 * US_PER_HOUR; t += US_PER_SECOND) {
      const { ask } = data.bestPrices(market, t);
      if (ask < low) {
        low = ask;
        lowAt = t;
      }
    }
    expect(data.bestPrices(market, t0).ask).toBeGreaterThan(low);
    expect(lowAt % US_PER_MINUTE).not.toBe(0);
    for (const account of [once, often]) {
      account.deposit('spot', 'USDT', 1_000_000, t0);
      account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.5, price: low }, t0);
    }
    for (let t = t0 + US_PER_HOUR; t <= NOW; t += US_PER_HOUR) often.openOrders({}, t);
    once.openOrders({}, NOW);
    expect(once.myTrades({ symbol: SPOT })[0]?.tsUs).toBe(lowAt);
    expect(often.myTrades({ symbol: SPOT })[0]?.tsUs).toBe(lowAt);
  });

  test('an order whose market expires frees its collateral before later fills', () => {
    const expiry = quarterlyExpiriesUs(NOW)[0]!;
    const DATED = `BTC/USDT:USDT-${expiryCode(expiry)}`;
    const t0 = expiry - US_PER_HOUR;
    const venue = new DemoVenue({ seed: 7, clock: frozenClock(expiry + US_PER_DAY), history: false });
    const data = venue.marketData('binance');
    const perp = data.market(PERP, t0);
    let before = 0;
    for (let t = t0; t <= expiry; t += US_PER_SECOND) before = Math.max(before, data.bestPrices(perp, t).bid);
    let fillAt = expiry + US_PER_SECOND;
    while (data.bestPrices(perp, fillAt).bid <= before) {
      fillAt += US_PER_SECOND;
      if (fillAt > expiry + 12 * US_PER_HOUR) throw new Error('the invented market never rose past the order');
    }
    const price = data.bestPrices(perp, fillAt).bid;
    const dated = data.market(DATED, t0);
    const low = snap(data.bestPrices(dated, t0).bid * 0.9, dated.priceDecimals, 'floor');
    // A long, a sell that only reduces it when placed (so it locks nothing), the long
    // closed, then a resting buy on the dated market that locks collateral until expiry.
    const setup = (key: string, deposit: number) => {
      const account = venue.account('binance', key);
      account.deposit('future', 'USDT', deposit, t0);
      account.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 1 }, t0);
      const sell = account.createOrder({ symbol: PERP, type: 'limit', side: 'sell', amount: 1, price }, t0);
      account.createOrder({ symbol: PERP, type: 'market', side: 'sell', amount: 1 }, t0);
      const free = account.available('future', 'USDT', t0);
      const buy = account.createOrder({ symbol: DATED, type: 'limit', side: 'buy', amount: 1, price: low }, t0);
      return { account, sell, buy, free, lock: free - account.available('future', 'USDT', t0) };
    };
    const probe = setup('probe', 1_000_000);
    expect(probe.lock).toBeGreaterThan(0);
    expect(probe.account.available('future', 'USDT', fillAt - US_PER_SECOND)).toBeCloseTo(probe.free, 6);
    const need = probe.free - probe.account.available('future', 'USDT', fillAt);
    // Enough for the sell once the dated order's lock is gone, not while it is held.
    const deposit = need - (probe.free - 1_000_000) + probe.lock / 2;
    const once = setup('once', deposit);
    const often = setup('often', deposit);
    often.account.openOrders({}, expiry);
    for (const { account, sell, buy } of [once, often]) {
      expect(account.order(sell.id, PERP, fillAt).status).toBe('closed');
      expect(account.myTrades({ symbol: PERP }).at(-1)?.tsUs).toBe(fillAt);
      const expired = account.order(buy.id, DATED, fillAt);
      expect(expired.status).toBe('canceled');
      expect(expired.lastUpdateTsUs).toBe(expiry);
    }
  });
});

describe('bounded state', () => {
  test('an account keeps its newest closed orders, trades, ledger entries and transfers', () => {
    const account = make();
    account.deposit('spot', 'USDT', 10_000_000);
    const market = account.data.market(SPOT);
    const low = snap(account.data.bestPrices(market, NOW).bid * 0.5, market.priceDecimals, 'floor');
    const open = account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.01, price: low });
    const first = account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.01 });
    for (let i = 1; i < MAX_HISTORY + 20; i++) {
      account.createOrder({ symbol: SPOT, type: 'market', side: i % 2 === 0 ? 'buy' : 'sell', amount: 0.01 });
    }
    for (let i = 0; i < MAX_HISTORY + 3; i++) account.transfer({ code: 'USDT', amount: 1, from: 'spot', to: 'funding' });
    const orders = account.orders();
    // The open order is the oldest one and stays; the oldest closed ones are gone.
    expect(orders).toHaveLength(MAX_HISTORY + 1);
    expect(orders[0]!.id).toBe(open.id);
    expect(account.order(open.id).status).toBe('open');
    expectError(() => account.order(first.id), 'OrderNotFound');
    expect(account.myTrades()).toHaveLength(MAX_HISTORY);
    expect(account.myTrades().at(-1)!.orderId).toBe(orders.at(-1)!.id);
    expect(account.ledger()).toHaveLength(MAX_HISTORY);
    expect(account.transfers()).toHaveLength(MAX_HISTORY);
  });

  test('an order placed long ago stays readable once it closes; the order that closed first goes', () => {
    const account = make();
    account.deposit('spot', 'USDT', 10_000_000);
    const market = account.data.market(SPOT);
    const low = snap(account.data.bestPrices(market, NOW).bid * 0.5, market.priceDecimals, 'floor');
    const resting = account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.01, price: low });
    const first = account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.01 });
    for (let i = 1; i < MAX_HISTORY; i++) {
      account.createOrder({ symbol: SPOT, type: 'market', side: i % 2 === 0 ? 'buy' : 'sell', amount: 0.01 });
    }
    account.cancelOrder(resting.id);
    expect(account.order(resting.id).status).toBe('canceled');
    expectError(() => account.order(first.id), 'OrderNotFound');
    const orders = account.orders();
    expect(orders).toHaveLength(MAX_HISTORY);
    expect(orders[0]!.id).toBe(resting.id);
  });

  test('an account holds at most MAX_OPEN_ORDERS resting orders', () => {
    const account = make();
    account.deposit('spot', 'USDT', 100_000_000);
    const market = account.data.market(SPOT);
    const low = snap(account.data.bestPrices(market, NOW).bid * 0.5, market.priceDecimals, 'floor');
    const place = () => account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.01, price: low });
    const placed = Array.from({ length: MAX_OPEN_ORDERS }, place);
    expectError(place, 'InvalidOrder');
    // Orders that fill or cancel at once never rest, so the cap does not stop them.
    expect(account.createOrder({ symbol: SPOT, type: 'market', side: 'buy', amount: 0.01 }).status).toBe('closed');
    expect(account.createOrder({ symbol: SPOT, type: 'limit', side: 'buy', amount: 0.01, price: low, timeInForce: 'IOC' }).status).toBe('canceled');
    account.cancelOrder(placed[0]!.id);
    expect(place().status).toBe('open');
  });

  test('an account uses at most MAX_SYMBOLS symbols', () => {
    const account = make();
    const symbol = (i: number) => `Q${String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26))}/USDT:USDT`;
    for (let i = 0; i < MAX_SYMBOLS; i++) account.setLeverage(2, symbol(i));
    expectError(() => account.setLeverage(2, symbol(MAX_SYMBOLS)), 'BadRequest');
    expectError(() => account.createOrder({ symbol: PERP, type: 'market', side: 'buy', amount: 0.01 }), 'BadRequest');
    expect(account.setLeverage(3, symbol(0)).leverage).toBe(3);
  });
});
