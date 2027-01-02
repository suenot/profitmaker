import { describe, expect, it } from 'vitest';
import type { Trade } from '@profitmaker/types/contract';
import { bool, number, oneOf, readConfig, text } from './config';
import { adaptivePriceDecimals, decimalsOf, formatCompact, formatGrouped, formatSize, sizeDecimals, sourceDecimals } from './format';
import { DEFAULT_LOOK, readLookOverride, resolveLook, themeLook } from './look';
import { bookTickSize, buildRows, formatStep, groupSide, inferTickSize, readOrderBookConfig, stepDecimals } from './orderbook/book';
import { askDepthAt, bidDepthAt, buildDepthSeries, compactAmount } from './orderbook/depth';
import { gapText, isGap, withGaps } from './trades/gaps';
import { mergedSource, newestEdge, processTrades, readTradesConfig, rowEmphasis, tapeColumns, tapeStats, DEFAULT_FILTERS } from './trades/view';

const trade = (id: string, ts: number, price: number, amount: number, side: 'buy' | 'sell'): Trade => ({ id, ts_us: ts as Trade['ts_us'], price, amount, side });

describe('widget config', () => {
  it('reads each field over the defaults and drops invalid values', () => {
    const cfg = readConfig({ a: 3, b: 'x', c: 'nope', d: 7 }, { a: 1, b: true, c: 'one', d: 2 }, { a: number(0, 5), b: bool, c: oneOf(['one', 'two']), d: number(0, 5) });
    expect(cfg).toEqual({ a: 3, b: true, c: 'one', d: 2 });
    expect(text(5, 'x')).toBe('x');
    expect(readConfig(undefined, { a: 1 }, { a: number() })).toEqual({ a: 1 });
  });
});

describe('widget look', () => {
  it('keeps known override values only and resolves over the theme', () => {
    expect(readLookOverride({ book: 'ladder', tape: 'nope', rowHeight: 17 })).toEqual({ book: 'ladder' });
    expect(readLookOverride({ book: 'x' })).toBeUndefined();
    expect(readLookOverride(null)).toBeUndefined();
    expect(resolveLook(DEFAULT_LOOK, { rowHeight: 16 })).toEqual({ book: 'classic', tape: 'classic', rowHeight: 16 });
  });
  it('takes the look from a terminal theme, the default without one', () => {
    const style = { radiusWindow: 8, headerHeight: 32, windowPadding: 4, windowBorder: false, shadow: false, book: 'bars' as const, tape: 'plain' as const, rowHeight: 20 };
    expect(themeLook({ terminal: { style, light: {}, dark: {} } })).toEqual({ book: 'bars', tape: 'plain', rowHeight: 20 });
    expect(themeLook(undefined)).toEqual(DEFAULT_LOOK);
  });
});

describe('number formats', () => {
  it('keeps small prices and adjacent levels distinct', () => {
    expect(adaptivePriceDecimals([88390.79, 88392.56], 2)).toBe(2);
    expect(adaptivePriceDecimals([0.000341, 0.000342], 2)).toBe(6);
    expect(adaptivePriceDecimals([], 3)).toBe(3);
    // float noise: 88393.33 - 88393.32 is 0.0099999999948 (the React client asked for 3 decimals)
    expect(adaptivePriceDecimals([88393.33, 88393.32], 2)).toBe(2);
  });
  it('prints sizes with the digits they need (React printed 0.00 under 0.005)', () => {
    expect(formatSize(0.0042)).toBe('0.0042');
    expect(formatSize(0.0213)).toBe('0.021');
    expect(formatSize(0.02)).toBe('0.02');
    expect(formatSize(1.5)).toBe('1.50');
    expect(formatSize(1234.5)).toBe('1,234.50');
    expect(sizeDecimals(0.00000001)).toBe(8);
    expect(formatSize(0.000000001)).toBe('1.0e-9');
    expect(decimalsOf(0.25)).toBe(2);
    expect(decimalsOf(10)).toBe(0);
    expect(decimalsOf(2e-9)).toBe(9);
    expect(decimalsOf(0.1 + 0.2)).toBe(1);
    expect(sourceDecimals([88392.27, 88400.3])).toBe(2);
    expect(sourceDecimals([1.2345, 1.2346])).toBe(4);
    expect(sourceDecimals([0.000341])).toBe(6);
    expect(formatGrouped(1994.126)).toBe('1,994.13');
    expect(formatCompact(1500)).toBe('1.50K');
    expect(formatCompact(2_500_000)).toBe('2.50M');
  });
});

describe('order book', () => {
  it('infers the tick from the book and never lets it grow', () => {
    expect(inferTickSize([100, 100.01, 100.03], 1)).toBe(0.01);
    expect(bookTickSize([100, 100.5], 0.01)).toBe(0.01);
    expect(stepDecimals(0.25)).toBe(2);
    expect(formatStep(0.01 * 25)).toBe('0.25');
    // a tiny step is not taken for zero: grouping keeps its prices
    expect(stepDecimals(2e-9)).toBe(9);
    expect(groupSide([[1e-7, 1], [1.01e-7, 1]], 2e-9, 'ask').map((r) => r.price)).toEqual([1e-7, 1.02e-7]);
  });
  it('groups bids down and asks up so the grouped spread stays open', () => {
    const bids = groupSide([[100.07, 1], [100.02, 2], [99.95, 1]], 0.1, 'bid');
    expect(bids.map((r) => [r.price, r.amount])).toEqual([[100, 3], [99.9, 1]]);
    const asks = groupSide([[100.11, 1], [100.19, 1], [100.21, 2]], 0.1, 'ask');
    expect(asks.map((r) => [r.price, r.amount])).toEqual([[100.2, 2], [100.3, 2]]);
  });
  it('builds rows with running totals, spread and bar maxima', () => {
    const r = buildRows([[100, 1], [99.99, 2], [99.98, 3]], [[100.01, 0.5], [100.02, 1]], { depth: 2 });
    expect(r.bids.map((x) => x.cumulative)).toEqual([1, 3]);
    expect(r.asks.map((x) => x.cumulative)).toEqual([0.5, 1.5]);
    expect(r.spread).toBeCloseTo(0.01);
    expect(r.spreadPct).toBeCloseTo(0.01);
    expect(r.maxAmount).toBe(2);
    expect(r.maxCumulative).toBe(3);
    expect(r.bids[0]!.total).toBe(100);
  });
  it('reads its config with defaults for missing or foreign values', () => {
    expect(readOrderBookConfig({})).toMatchObject({ displayDepth: 10, showCumulative: true, groupMultiplier: 1, view: 'book' });
    expect(readOrderBookConfig({ displayDepth: 20, groupMultiplier: 3, view: 'depth', look: { book: 'bars' } })).toMatchObject({ displayDepth: 20, groupMultiplier: 1, view: 'depth', look: { book: 'bars' } });
    expect(readOrderBookConfig({ displayDepth: 2.5 }).displayDepth).toBe(10);
  });
  it('builds a depth series over a window centred on the mid', () => {
    const s = buildDepthSeries([[99, 1], [98, 2], [90, 5]], [[101, 1], [102, 1]])!;
    expect(s.mid).toBe(100);
    expect(s.domain).toEqual([98, 102]);
    expect(s.bidTotal).toBe(3);
    expect(s.askTotal).toBe(2);
    expect(bidDepthAt(s.points, 98.5)).toBe(1);
    expect(askDepthAt(s.points, 101.5)).toBe(1);
    expect(buildDepthSeries([], [])).toBeNull();
  });
  it('keeps integer zeros in compact amounts (React printed 120 as 12)', () => {
    expect(compactAmount(120)).toBe('120');
    expect(compactAmount(1.5)).toBe('1.5');
    expect(compactAmount(0.25)).toBe('0.25');
    expect(compactAmount(2500)).toBe('2.5K');
  });
});

describe('trades tape', () => {
  const raw = [trade('1', 1, 100, 1, 'buy'), trade('2', 2, 101, 0.5, 'sell'), trade('3', 3, 101, 0.25, 'sell'), trade('4', 4, 99, 2, 'buy')];
  const base = { filters: DEFAULT_FILTERS, sortBy: 'timestamp' as const, sortOrder: 'desc' as const, mergeSamePrice: false, limit: 0 };
  it('sorts newest first and caps from the newest end', () => {
    expect(processTrades(raw, base).map((t) => t.id)).toEqual(['4', '3', '2', '1']);
    expect(processTrades(raw, { ...base, sortOrder: 'asc', limit: 2 }).map((t) => t.id)).toEqual(['3', '4']);
    expect(processTrades(raw, { ...base, limit: 2 }).map((t) => t.id)).toEqual(['4', '3']);
  });
  it('filters by side and bounds, ignoring half-typed bounds', () => {
    expect(processTrades(raw, { ...base, filters: { ...DEFAULT_FILTERS, side: 'sell' } }).map((t) => t.id)).toEqual(['3', '2']);
    expect(processTrades(raw, { ...base, filters: { ...DEFAULT_FILTERS, minAmount: '0.5', maxPrice: 'x' } }).map((t) => t.id)).toEqual(['4', '2', '1']);
  });
  it('merges consecutive prints at one price and side', () => {
    const merged = processTrades(raw, { ...base, mergeSamePrice: true });
    expect(merged.map((t) => [t.id, t.amount])).toEqual([['4', 2], ['2', 0.75], ['1', 1]]);
    expect(merged[1]!.ts_us).toBe(3);
    // the merged row keeps the print whose time it shows (for its time precision)
    expect(mergedSource.get(merged[1]!)?.id).toBe('3');
  });
  it('merges runs that follow each other in time, then sorts', () => {
    const tape = [trade('a', 1, 10, 5, 'buy'), trade('b', 2, 11, 10, 'buy'), trade('c', 3, 10, 6, 'buy')];
    // by size: the two prints at 10 were apart in time (b between them), so they stay apart
    expect(processTrades(tape, { ...base, sortBy: 'amount', sortOrder: 'asc', mergeSamePrice: true }).map((t) => t.amount)).toEqual([5, 6, 10]);
    const run = [trade('a', 1, 10, 5, 'buy'), trade('b', 2, 10, 6, 'buy'), trade('c', 3, 11, 10, 'buy')];
    expect(processTrades(run, { ...base, sortBy: 'amount', sortOrder: 'asc', mergeSamePrice: true }).map((t) => t.amount)).toEqual([10, 11]);
  });
  it('keeps prints apart that a gap lies between', () => {
    const run = [trade('a', 1, 10, 5, 'buy'), trade('b', 2, 10, 6, 'buy'), trade('c', 8, 10, 7, 'buy')];
    expect(processTrades(run, { ...base, mergeSamePrice: true, gaps: [{ from_us: 2, to_us: 8 }] }).map((t) => t.amount)).toEqual([7, 11]);
  });
  it('finds the edge where the newest print is', () => {
    expect(newestEdge('timestamp', 'desc')).toBe('top');
    expect(newestEdge('timestamp', 'asc')).toBe('bottom');
    expect(newestEdge('price', 'desc')).toBeNull();
  });
  it('counts the tape and emphasizes large prints', () => {
    expect(tapeStats(raw)).toEqual({ totalAmount: 3.75, totalVolume: 100 + 50.5 + 25.25 + 198, buyCount: 2, sellCount: 2 });
    expect(rowEmphasis(10, 50)).toEqual({ large: false, alpha: 0.1 });
    expect(rowEmphasis(250, 50).alpha).toBeCloseTo(0.73);
    expect(rowEmphasis(10, 0).large).toBe(false);
  });
  it('reads its config, nested filters included', () => {
    const c = readTradesConfig({ tradesLimit: 200, filters: { side: 'buy', minPrice: 5 }, sortOrder: 'up' });
    expect(c.tradesLimit).toBe(200);
    expect(c.filters).toEqual({ ...DEFAULT_FILTERS, side: 'buy' });
    expect(c.sortOrder).toBe('desc');
    expect(c.autoScroll).toBe(true);
  });
});

describe('gaps of the tape', () => {
  const rows = [trade('d', 9, 1, 1, 'buy'), trade('c', 8, 1, 1, 'buy'), trade('b', 2, 1, 1, 'buy'), trade('a', 1, 1, 1, 'buy')];
  const shown = (list: readonly Trade[], gaps: { from_us: number; to_us: number }[], newestFirst = true) =>
    withGaps(list, gaps, (t) => t.ts_us, newestFirst).map((r) => (isGap(r) ? '-' : r.id)).join('');

  it('stands between the prints on both sides of it, whichever way the tape runs', () => {
    expect(shown(rows, [{ from_us: 2, to_us: 8 }])).toBe('dc-ba');
    expect(shown([...rows].reverse(), [{ from_us: 2, to_us: 8 }], false)).toBe('ab-cd');
    expect(shown(rows, [{ from_us: 1, to_us: 2 }, { from_us: 8, to_us: 9 }])).toBe('d-cb-a');
  });
  it('stays when the prints next to it are filtered out, and goes with the last older print', () => {
    expect(shown(rows.filter((t) => t.id !== 'c' && t.id !== 'b'), [{ from_us: 2, to_us: 8 }])).toBe('d-a');
    expect(shown(rows.slice(2), [{ from_us: 2, to_us: 8 }])).toBe('-ba');
    expect(shown(rows.slice(0, 2), [{ from_us: 2, to_us: 8 }])).toBe('dc');
    expect(shown([], [{ from_us: 2, to_us: 8 }])).toBe('');
  });
  it('says how long it is, without digits nobody needs', () => {
    expect([400_000, 12_345_678, 90_000_000, 7_200_000_000].map((us) => gapText({ from_us: 5, to_us: 5 + us }))).toEqual(['under 1s without data', '12s without data', '1m 30s without data', '2h without data']);
  });
});

describe('tapeColumns', () => {
  const PX = 7.25;
  /** Width of every column in px, as the browser shares the row. */
  const widths = (time: number, price: number, width: number) => {
    const { template } = tapeColumns(time, price, width, PX);
    const fr = [...template.matchAll(/([\d.]+)fr/g)].map((m) => Number(m[1]));
    const free = width - (fr.length + 1) * 8;
    return fr.map((n) => (n / fr.reduce((x, y) => x + y, 0)) * free);
  };

  it('a time with milliseconds fits at every width a widget can have', () => {
    for (let width = 248; width <= 900; width += 4) {
      const [time, price] = widths('12:34:56.789'.length, '88,393.88'.length, width);
      expect(time!, String(width)).toBeGreaterThanOrEqual(12 * PX);
      expect(price!, String(width)).toBeGreaterThanOrEqual(9 * PX);
    }
  });

  it('Total leaves first, and all four show before the width is known', () => {
    expect(tapeColumns(12, 9, 248, PX).total).toBe(false);
    expect(tapeColumns(12, 9, 420, PX).total).toBe(true);
    expect(tapeColumns(8, 9, 300, PX).total).toBe(true);
    expect(tapeColumns(12, 9, 0, PX).total).toBe(true);
  });
});
