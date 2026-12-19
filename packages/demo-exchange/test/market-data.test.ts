import { describe, expect, test } from 'bun:test';
import { US_PER_HOUR, US_PER_MINUTE, US_PER_SECOND } from '../src/clock';
import { candleOpenUs, snap, timeframeUs } from '../src/market-data';
import { anchorUsd, listedSymbols, marketFor, quarterlyExpiriesUs } from '../src/markets';
import { NOW, expectError, feed } from './helpers';

const SPOT = 'BTC/USDT';
const PERP = 'BTC/USDT:USDT';

describe('determinism', () => {
  test('fresh instances return the same data', () => {
    const a = feed();
    const b = feed();
    expect(a.ticker(PERP)).toEqual(b.ticker(PERP));
    expect(a.orderBook(PERP, 20)).toEqual(b.orderBook(PERP, 20));
    expect(a.trades(PERP, { limit: 50 })).toEqual(b.trades(PERP, { limit: 50 }));
    expect(a.ohlcv(PERP, '1h', { limit: 48 })).toEqual(b.ohlcv(PERP, '1h', { limit: 48 }));
  });

  test('the seed and the exchange change the data', () => {
    expect(feed(1).ticker(SPOT).last).not.toBe(feed(2).ticker(SPOT).last);
    expect(feed(42, 'binance').ticker(SPOT).last).not.toBe(feed(42, 'bybit').ticker(SPOT).last);
  });

  test('a read at a given time does not depend on the clock', () => {
    const at = NOW - US_PER_HOUR;
    const early = feed(42, 'binance', NOW).ohlcv(PERP, '1m', { atUs: at, limit: 30 });
    const late = feed(42, 'binance', NOW + 24 * US_PER_HOUR).ohlcv(PERP, '1m', { atUs: at, limit: 30 });
    expect(late).toEqual(early);
  });
});

describe('candles', () => {
  for (const tf of ['1m', '15m', '1h', '1d', '1w']) {
    test(tf + ' candles are contiguous and consistent', () => {
      const step = timeframeUs(tf);
      const candles = feed().ohlcv(PERP, tf, { limit: 120 });
      expect(candles).toHaveLength(120);
      expect(candles.at(-1)![0]).toBe(candleOpenUs(NOW, step));
      candles.forEach(([ts, open, high, low, close, volume], i) => {
        expect(low).toBeLessThanOrEqual(Math.min(open, close));
        expect(high).toBeGreaterThanOrEqual(Math.max(open, close));
        expect(volume).toBeGreaterThanOrEqual(0);
        if (i === 0) return;
        const prev = candles[i - 1]!;
        expect(ts - prev[0]).toBe(step);
        expect(open).toBe(prev[4]);
      });
    });
  }

  test('closed candles never change; the forming one only grows', () => {
    const f = feed();
    const early = f.ohlcv(PERP, '1h', { atUs: NOW + 20 * US_PER_MINUTE, limit: 10 });
    const late = f.ohlcv(PERP, '1h', { atUs: NOW + 5 * US_PER_HOUR, sinceUs: early[0]![0], limit: 10 });
    expect(late.slice(0, 9)).toEqual(early.slice(0, 9));
    const forming = early[9]!;
    const done = late[9]!;
    expect(done[0]).toBe(forming[0]);
    expect(done[1]).toBe(forming[1]);
    expect(done[2]).toBeGreaterThanOrEqual(forming[2]);
    expect(done[3]).toBeLessThanOrEqual(forming[3]);
    expect(done[5]).toBeGreaterThanOrEqual(forming[5]);
  });

  test('since reads forward from the first open at or after it', () => {
    const step = timeframeUs('1m');
    const since = NOW - 10 * step + 1;
    const candles = feed().ohlcv(PERP, '1m', { sinceUs: since, limit: 5 });
    expect(candles).toHaveLength(5);
    expect(candles[0]![0]).toBe(candleOpenUs(since, step) + step);
    expect(candles[4]![0] - candles[0]![0]).toBe(4 * step);
  });
});

describe('order book', () => {
  test('levels are sorted and the book does not cross', () => {
    for (const symbol of [SPOT, PERP, 'ETH/BTC']) {
      const book = feed().orderBook(symbol, 20);
      expect(book.bids.length).toBeGreaterThan(0);
      expect(book.bids.length).toBeLessThanOrEqual(20);
      expect(book.asks.length).toBeGreaterThan(0);
      expect(book.asks.length).toBeLessThanOrEqual(20);
      expect(book.bids[0]![0]).toBeLessThan(book.asks[0]![0]);
      for (let i = 1; i < book.bids.length; i++) expect(book.bids[i]![0]).toBeLessThan(book.bids[i - 1]![0]);
      for (let i = 1; i < book.asks.length; i++) expect(book.asks[i]![0]).toBeGreaterThan(book.asks[i - 1]![0]);
      for (const [, amount] of [...book.bids, ...book.asks]) expect(amount).toBeGreaterThan(0);
      expect(book.tsUs).toBeLessThanOrEqual(NOW);
    }
  });

  test('the top of the book is the best bid and ask', () => {
    const f = feed();
    const book = f.orderBook(PERP, 5);
    const best = f.bestPrices(f.market(PERP), NOW);
    expect(book.bids[0]![0]).toBe(best.bid);
    expect(book.asks[0]![0]).toBe(best.ask);
  });
});

describe('trades', () => {
  test('latest trades are unique, sorted and priced', () => {
    const trades = feed().trades(PERP, { limit: 200 });
    expect(trades.length).toBeGreaterThan(0);
    expect(trades.length).toBeLessThanOrEqual(200);
    expect(new Set(trades.map((t) => t.id)).size).toBe(trades.length);
    for (let i = 1; i < trades.length; i++) expect(trades[i]!.tsUs).toBeGreaterThanOrEqual(trades[i - 1]!.tsUs);
    expect(trades.at(-1)!.tsUs).toBeLessThanOrEqual(NOW);
    for (const t of trades) {
      expect(t.amount).toBeGreaterThan(0);
      expect(Math.abs(t.cost / (t.price * t.amount) - 1)).toBeLessThan(1e-3);
    }
  });

  test('since reads forward and later reads keep the same trades', () => {
    const since = NOW - 2 * US_PER_MINUTE;
    const trades = feed().trades(SPOT, { sinceUs: since, limit: 20 });
    expect(trades.length).toBeGreaterThan(0);
    for (const t of trades) expect(t.tsUs).toBeGreaterThanOrEqual(since);
    const later = feed().trades(SPOT, { sinceUs: since, limit: 20, atUs: NOW + US_PER_MINUTE });
    expect(later.slice(0, trades.length)).toEqual(trades);
  });
});

describe('tickers and markets', () => {
  test('the ticker is consistent', () => {
    const t = feed().ticker(SPOT);
    expect(t.low).toBeLessThanOrEqual(t.last);
    expect(t.last).toBeLessThanOrEqual(t.high);
    expect(t.bid).toBeLessThan(t.ask);
    expect(t.quoteVolume).toBeGreaterThan(0);
    expect(t.tsUs).toBeLessThanOrEqual(NOW);
  });

  test('every listed symbol resolves and quotes', () => {
    const f = feed();
    for (const symbol of listedSymbols(NOW)) {
      const m = f.market(symbol);
      expect(m.symbol).toBe(symbol);
      expect(m.tick).toBeGreaterThan(0);
      expect(m.step).toBeGreaterThan(0);
      const t = f.ticker(symbol);
      expect(t.bid).toBeLessThan(t.ask);
    }
  });

  test('an unlisted symbol still trades', () => {
    expect(feed().ticker('ABC/USDT').last).toBeGreaterThan(0);
  });

  test('bad symbols and timeframes are rejected', () => {
    expectError(() => feed().ticker('BTCUSDT'), 'BadSymbol');
    expectError(() => feed().ohlcv(PERP, '7m'), 'BadRequest');
  });
});

describe('futures stats', () => {
  test('a spot symbol maps to its perpetual', () => {
    const s = feed().futuresStats(SPOT);
    expect(s).not.toBeNull();
    expect(s!.symbol).toBe(PERP);
    expect(s!.requestedSymbol).toBe(SPOT);
    expect(s!.kind).toBe('swap');
    expect(s!.unsupported).toEqual([]);
    expect(s!.failed).toEqual([]);
    expect(s!.fundingRate).toBeDefined();
    expect(s!.nextFundingUs!).toBeGreaterThan(NOW);
  });

  test('a quarterly future has an expiry and no funding', () => {
    const quarterly = listedSymbols(NOW).find((s) => /-\d{6}$/.test(s));
    expect(quarterly).toBeDefined();
    const s = feed().futuresStats(quarterly!);
    expect(s!.kind).toBe('future');
    expect(s!.expiryUs!).toBeGreaterThan(NOW);
    expect(s!.fundingRate).toBeUndefined();
  });

  test('a malformed symbol gives null', () => {
    expect(feed().futuresStats('BTCUSDT')).toBeNull();
  });
});

describe('lookups and rounding', () => {
  test('snap treats only float error as on the step', () => {
    expect(snap(1000.0000000095, 8, 'floor')).toBe(1000);
    expect(snap(0.1 * 3, 1, 'ceil')).toBe(0.3);
    expect(snap(0.1 + 0.2, 8, 'ceil')).toBe(0.3);
    expect(snap(0.123456789, 8, 'floor')).toBe(0.12345678);
    expect(snap(0.123456789, 8, 'ceil')).toBe(0.12345679);
  });

  test('timeframes and anchor prices read their own keys only', () => {
    expectError(() => timeframeUs('toString'), 'BadRequest');
    expectError(() => timeframeUs('constructor'), 'BadRequest');
    for (const code of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const usd = anchorUsd(code);
      expect(Number.isFinite(usd) && usd > 0).toBe(true);
    }
  });

  test('dated futures keep their expiry across the turn of a century', () => {
    const now = Date.UTC(2099, 10, 15, 12) * 1000;
    const expiries = quarterlyExpiriesUs(now);
    expect(new Date(expiries[1]! / 1000).getUTCFullYear()).toBe(2100);
    const dated = listedSymbols(now).filter((symbol) => /-\d{6}$/.test(symbol));
    expect(dated.length).toBeGreaterThan(0);
    for (const symbol of dated) expect(expiries).toContain(marketFor(symbol, now).expiryUs!);
  });

  test('a minute top is the lowest ask and highest bid of its 60 seconds, cached', () => {
    const data = feed();
    const market = data.market(PERP);
    const minute = Math.floor(NOW / US_PER_MINUTE) - 30;
    let minAsk = Number.POSITIVE_INFINITY;
    let maxBid = Number.NEGATIVE_INFINITY;
    for (let s = 0; s < 60; s++) {
      const best = data.bestPrices(market, minute * US_PER_MINUTE + s * US_PER_SECOND);
      minAsk = Math.min(minAsk, best.ask);
      maxBid = Math.max(maxBid, best.bid);
    }
    const top = data.minuteTop(market, minute);
    expect(top).toEqual({ minAsk, maxBid });
    expect(data.minuteTop(market, minute)).toBe(top);
  });
});
