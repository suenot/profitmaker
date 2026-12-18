import { describe, expect, test } from 'bun:test';
import { US_PER_DAY, US_PER_HOUR, US_PER_MINUTE, frozenClock } from '../src/clock';
import { snap } from '../src/market-data';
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
});
