import { describe, expect, it } from 'vitest';
import type { MyTrade, Position } from '@profitmaker/types/contract';
import { SKEW_US, contractSizeOf, dayStartUs, isInverse, netSize, openPnl, openingSize, quoteOf, sessionPnl, unrealizedOf } from './pnl';

const fill = (ts_us: number, side: 'buy' | 'sell', amount: number, price: number, fee?: { currency: string; cost: number }, cost?: number): MyTrade =>
  ({ id: `f${ts_us}`, symbol: 'BTC/USDT', side, amount, price, ts_us, fee: fee ?? null, cost: cost ?? amount * price }) as MyTrade;

describe('session P&L', () => {
  it('realizes on closes at the average entry and counts wins', () => {
    const s = sessionPnl([fill(1, 'buy', 1, 100), fill(2, 'buy', 1, 110), fill(3, 'sell', 1, 120), fill(4, 'sell', 1, 100)], { sinceUs: 0 });
    // Entry 105: +15, then -5.
    expect(s.realized).toBeCloseTo(10);
    expect(s).toMatchObject({ fills: 4, closes: 2, wins: 1, carried: 0 });
  });

  it('realizes only the closing part of a flip and opens the rest at the fill', () => {
    const s = sessionPnl([fill(1, 'buy', 1, 100), fill(2, 'sell', 3, 110), fill(3, 'buy', 2, 100)], { sinceUs: 0 });
    expect(s.realized).toBeCloseTo(10 + 20);
    expect(s.closes).toBe(2);
  });

  it('adds fees in the quote currency and names the others', () => {
    const s = sessionPnl([fill(1, 'buy', 1, 100, { currency: 'USDT', cost: 0.1 }), fill(2, 'sell', 1, 101, { currency: 'BNB', cost: 0.0002 })], { sinceUs: 0, quote: 'USDT' });
    expect(s.fees).toBeCloseTo(0.1);
    expect(s.otherFees).toEqual(['BNB']);
  });

  it('leaves out fills before the session', () => {
    expect(sessionPnl([fill(1, 'buy', 1, 100), fill(5, 'sell', 1, 120)], { sinceUs: 3 })).toMatchObject({ fills: 1, realized: 0, closes: 0 });
  });

  it('does not realize against a position older than the session, and counts the fills that close it', () => {
    // Long 1 from yesterday: today sell 1 (closes it), then buy 1 at 100 and sell 1 at 105.
    const fills = [fill(10, 'sell', 1, 90), fill(11, 'buy', 1, 100), fill(12, 'sell', 1, 105)];
    const read = { sent: 10_000_000, read: 10_000_200 };
    const start = openingSize(0, read, fills, { sent: read.read + SKEW_US }, 10)!;
    expect(start).toBe(1);
    const s = sessionPnl(fills, { sinceUs: 10, startSize: start });
    expect(s).toMatchObject({ carried: 1, closes: 1, wins: 1 });
    expect(s.realized).toBeCloseTo(5);
    // Without the start size the first sell opens a short that never existed.
    expect(sessionPnl(fills, { sinceUs: 10 }).realized).toBeCloseTo(-10);
  });

  it("closes what the day opened before the older position, and keeps what is open", () => {
    // Long 1 from yesterday; today buy 1 at 100, sell 2 at 110, buy 0.5 at 105.
    const s = sessionPnl([fill(1, 'buy', 1, 100), fill(2, 'sell', 2, 110), fill(3, 'buy', 0.5, 105)], { sinceUs: 0, startSize: 1 });
    expect(s.realized).toBeCloseTo(10);
    expect(s).toMatchObject({ closes: 1, carried: 1, carriedSize: 0, open: { size: 0.5, entry: 105 } });
    expect(openPnl(s.open, 107)).toBeCloseTo(1);
    // A sell beyond both opens a short at its price.
    expect(sessionPnl([fill(1, 'sell', 3, 90)], { sinceUs: 0, startSize: 1 })).toMatchObject({ carried: 1, carriedSize: 0, open: { size: -2, entry: 90 } });
  });

  it('scales by the contract size', () => {
    const fills = [fill(1, 'buy', 10, 100, undefined, 100), fill(2, 'sell', 10, 110, undefined, 110)];
    expect(contractSizeOf(fills)).toBe(0.1);
    expect(sessionPnl(fills, { sinceUs: 0, contractSize: 0.1 }).realized).toBeCloseTo(10);
    expect(contractSizeOf([fill(1, 'buy', 2, 50)])).toBe(1);
    // No fill says its cost: the size is not known, not 1.
    expect(contractSizeOf([{ ...fill(1, 'buy', 2, 50), cost: null }])).toBeNull();
  });
});

describe('opening size', () => {
  const span = { sent: 10_000_000, read: 10_500_000 };
  const after = { sent: span.read + SKEW_US };

  it('takes the fills before a position read out of it, and leaves later ones out', () => {
    // Long 2 read at 10 s; today bought 1 at 1 s (in the read) and 1 at 20 s (not in it).
    expect(openingSize(2, span, [fill(1_000_000, 'buy', 1, 100), fill(20_000_000, 'buy', 1, 100)], after, 0)).toBe(1);
  });

  it('waits for a fills read that started after the position read, and for no fill near it', () => {
    expect(openingSize(1, span, [], { sent: span.read }, 0)).toBeNull();
    expect(openingSize(1, span, [fill(span.sent, 'buy', 1, 100)], after, 0)).toBeNull();
    expect(openingSize(1, span, [fill(span.sent - SKEW_US - 1, 'buy', 1, 100)], after, 0)).toBe(0);
  });
});

describe('P&L helpers', () => {
  it('finds midnight in the terminal time zone', () => {
    const noon = Date.UTC(2026, 11, 20, 12, 0, 0);
    expect(dayStartUs(noon, 'utc')).toBe(Date.UTC(2026, 11, 20) * 1000);
    expect(dayStartUs(noon, 'utc+3')).toBe((Date.UTC(2026, 11, 20) - 3 * 3_600_000) * 1000);
    expect(dayStartUs(Date.UTC(2026, 11, 20, 23, 0), 'utc+3')).toBe((Date.UTC(2026, 11, 21) - 3 * 3_600_000) * 1000);
    // The browser's zone: its calendar midnight, whatever the offset now.
    const local = new Date(noon);
    local.setHours(0, 0, 0, 0);
    expect(dayStartUs(noon, 'local')).toBe(local.getTime() * 1000);
  });

  it('reads the quote, the net size and the open P&L', () => {
    expect(quoteOf('BTC/USDT')).toBe('USDT');
    expect(quoteOf('BTC/USD:BTC')).toBe('BTC');
    expect(quoteOf('BTC/USDT:USDT-261226')).toBe('USDT');
    expect(isInverse('BTC/USD:BTC')).toBe(true);
    expect(isInverse('BTC/USDT:USDT')).toBe(false);
    expect(isInverse('BTC/USDT')).toBe(false);
    const p = (side: 'long' | 'short', contracts: number, extra: Partial<Position> = {}) =>
      ({ symbol: 'BTC/USDT:USDT', side, contracts, unrealized_pnl: null, mark_price: null, entry_price: null, contract_size: null, ...extra }) as Position;
    expect(netSize([p('long', 2), p('short', 0.5)], 'BTC/USDT:USDT')).toBe(1.5);
    expect(unrealizedOf(p('long', 2, { unrealized_pnl: 7 }))).toBe(7);
    expect(unrealizedOf(p('short', 2, { mark_price: 90, entry_price: 100, contract_size: 1 }))).toBe(20);
    // An unknown contract size is not taken as one.
    expect(unrealizedOf(p('short', 2, { mark_price: 90, entry_price: 100 }))).toBeNull();
    expect(unrealizedOf(null)).toBeNull();
    expect(unrealizedOf(p('long', 1))).toBeNull();
    expect(unrealizedOf({ ...p('long', 1, { mark_price: 2, entry_price: 1 }), symbol: 'BTC/USD:BTC' })).toBeNull();
  });
});
