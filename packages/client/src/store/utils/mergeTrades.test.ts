import { describe, expect, it } from 'vitest';
import type { Trade } from '../../types/dataProviders';
import { mergeTrades, tradeKey } from './mergeTrades';

const t = (id: string, timestamp: number, price = 100, amount = 1, side: Trade['side'] = 'buy'): Trade => ({ id, timestamp, price, amount, side });

describe('mergeTrades', () => {
  it('drops trades already on the tape (overlapping REST poll window)', () => {
    const tape = [t('1', 1), t('2', 2), t('3', 3)];
    const poll = [t('2', 2), t('3', 3), t('4', 4)];
    expect(mergeTrades(tape, poll).map((x) => x.id)).toEqual(['1', '2', '3', '4']);
  });

  it('returns the same array when nothing new arrived', () => {
    const tape = [t('1', 1), t('2', 2)];
    expect(mergeTrades(tape, [t('1', 1), t('2', 2)])).toBe(tape);
    expect(mergeTrades(tape, [])).toBe(tape);
  });

  it('dedups inside one batch and keeps a snapshot double-append to one copy', () => {
    const snapshot = [t('1', 1), t('2', 2)];
    const once = mergeTrades([], snapshot);
    expect(mergeTrades(once, snapshot)).toBe(once);
    expect(mergeTrades([], [t('9', 9), t('9', 9)])).toHaveLength(1);
  });

  it('orders by time when an older window lands after a newer one', () => {
    const tape = [t('5', 5), t('6', 6)];
    expect(mergeTrades(tape, [t('3', 3), t('4', 4)]).map((x) => x.id)).toEqual(['3', '4', '5', '6']);
  });

  it('keys trades without id by their fields', () => {
    const a = { ...t('', 10, 101, 0.5, 'sell') };
    const b = { ...t('', 10, 101, 0.5, 'sell') };
    expect(tradeKey(a)).toBe(tradeKey(b));
    expect(mergeTrades([a], [b])).toHaveLength(1);
    expect(mergeTrades([a], [{ ...b, amount: 0.6 }])).toHaveLength(2);
  });

  it('keeps the newest trades up to the limit', () => {
    const tape = [t('1', 1), t('2', 2), t('3', 3)];
    expect(mergeTrades(tape, [t('4', 4), t('5', 5)], 3).map((x) => x.id)).toEqual(['3', '4', '5']);
  });
});
