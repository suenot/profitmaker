import { describe, expect, it } from 'vitest';
import type { Trade } from '@profitmaker/types/contract';
import { TradeTape } from './tape';

/** A print at second `s`; the id is the time unless the source counts its prints another way. */
const at = (s: number, id = `t${s}`): Trade => ({ id, ts_us: (s * 1_000_000) as never, price: 100, amount: 1, side: 'buy' });
const span = (from: number, to: number, id?: (s: number) => string) => Array.from({ length: to - from + 1 }, (_, i) => at(from + i, id?.(from + i)));
const seconds = (tape: TradeTape) => tape.toArray().map((t) => t.ts_us / 1_000_000);
const gaps = (tape: TradeTape) => tape.gaps().map((g) => [g.from_us / 1_000_000, g.to_us / 1_000_000]);

describe('trade tape', () => {
  it('fills a pause of the stream from a read, each print once', () => {
    const tape = new TradeTape(100);
    tape.live(span(1, 3));
    tape.read(span(1, 3));
    tape.interrupt();
    tape.live(span(7, 8));
    expect(tape.waiting).toBe(true);
    expect(tape.read(span(1, 9))).toBe(3);
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(tape.waiting).toBe(false);
    expect(gaps(tape)).toEqual([]);
    // What the stream sends next is still taken, the read did not get ahead of it.
    tape.live([at(9)]);
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('takes the prints at the very edges of a pause when both sources name prints alike', () => {
    const tape = new TradeTape(100);
    tape.live([at(1), at(3, 'a')]);
    tape.interrupt();
    tape.live([at(7, 'd')]);
    tape.read([at(1), at(3, 'a'), at(3, 'b'), at(7, 'c'), at(7, 'd')]);
    expect(tape.toArray().map((t) => t.id).sort()).toEqual(['a', 'b', 'c', 'd', 't1']);
  });

  it('shows no print twice when the read names prints another way than the stream', () => {
    const other = (s: number) => `x${s}`;
    const tape = new TradeTape(100);
    tape.live(span(4, 5));
    tape.read(span(1, 6, other));
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5]);
    tape.interrupt();
    // The read answers before the stream sends again, and has a print the stream sends too.
    tape.read(span(1, 9, other));
    tape.live(span(8, 11));
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('waits for a read that reaches the first print after the pause', () => {
    const tape = new TradeTape(100);
    tape.live(span(1, 3));
    tape.interrupt();
    tape.live([at(9)]);
    tape.read(span(1, 5)); // the exchange is behind with its REST answers
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 9]);
    expect(tape.waiting).toBe(true);
    expect(gaps(tape)).toEqual([]);
    tape.read(span(1, 9));
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(tape.waiting).toBe(false);
  });

  it('marks what one page does not reach back to, until those prints leave the tape', () => {
    const tape = new TradeTape(6);
    tape.live(span(1, 3));
    tape.interrupt();
    tape.live([at(20)]);
    tape.read(span(18, 20));
    expect(seconds(tape)).toEqual([1, 2, 3, 18, 19, 20]);
    expect(gaps(tape)).toEqual([[3, 18]]);
    tape.live(span(21, 22));
    expect(gaps(tape)).toEqual([[3, 18]]);
    tape.live([at(23)]);
    expect(seconds(tape)).toEqual([18, 19, 20, 21, 22, 23]);
    expect(gaps(tape)).toEqual([]);
  });

  it('marks the rest of a pause when no read reached its end', () => {
    const tape = new TradeTape(100);
    tape.live(span(1, 3));
    tape.interrupt();
    tape.live([at(9)]);
    tape.read(span(1, 5));
    tape.giveUp();
    expect(tape.waiting).toBe(false);
    expect(gaps(tape)).toEqual([[5, 9]]);
  });

  it('marks nothing before the first print it ever had', () => {
    const tape = new TradeTape(100);
    tape.live([at(9)]);
    expect(tape.waiting).toBe(false); // the history is read on its own
    tape.giveUp();
    expect(gaps(tape)).toEqual([]);
    expect(seconds(tape)).toEqual([9]);
  });

  it('needs no read where the stream itself goes back to a print the tape has', () => {
    const tape = new TradeTape(100);
    tape.read(span(1, 3));
    tape.live(span(3, 5));
    expect(tape.waiting).toBe(false);
    tape.interrupt();
    tape.live(span(5, 8)); // a stream that begins with the last prints
    expect(tape.waiting).toBe(false);
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('keeps two pauses apart and fills both from one page', () => {
    const tape = new TradeTape(100);
    tape.live(span(1, 2));
    tape.interrupt();
    tape.live(span(5, 6));
    tape.interrupt();
    tape.live(span(9, 10));
    tape.read(span(1, 12));
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(tape.waiting).toBe(false);
    expect(gaps(tape)).toEqual([]);
  });

  it('marks a hole between two polls whose pages do not meet, and none between pages that do', () => {
    const tape = new TradeTape(100);
    tape.read(span(1, 5));
    tape.read(span(4, 8));
    expect(gaps(tape)).toEqual([]);
    tape.read(span(12, 15));
    expect(seconds(tape)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15]);
    expect(gaps(tape)).toEqual([[8, 12]]);
  });

  it('leaves a pause open while the answers are empty', () => {
    const tape = new TradeTape(100);
    tape.live([at(1)]);
    tape.interrupt();
    expect(tape.read([])).toBe(0);
    tape.live([at(4)]);
    expect(tape.waiting).toBe(true);
    expect(gaps(tape)).toEqual([]);
  });
});
