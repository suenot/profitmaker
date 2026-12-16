import { describe, it, expect } from 'vitest';
import {
  decimalPlaces,
  roundToStep,
  isUsableStep,
  safeStep,
  notionalValue,
  generateClientOrderId,
  retargetReset,
  isDecimalDraft,
  parseDecimalDraft,
  formatDecimal,
  feeRateOrDefault,
  buyCostWithFee,
  maxBuyAmount,
} from './orderMath';

describe('decimalPlaces', () => {
  it('counts decimals in plain notation', () => {
    expect(decimalPlaces(1)).toBe(0);
    expect(decimalPlaces(0.1)).toBe(1);
    expect(decimalPlaces(0.0001)).toBe(4);
    expect(decimalPlaces(87000.12)).toBe(2);
  });

  it('counts decimals in exponential notation', () => {
    // Tick sizes below 1e-6 stringify as exponents, which a naive split('.') misses.
    expect(decimalPlaces(1e-8)).toBe(8);
    expect(decimalPlaces(1.25e-7)).toBe(9);
  });

  it('returns 0 for non-finite input', () => {
    expect(decimalPlaces(Infinity)).toBe(0);
    expect(decimalPlaces(NaN)).toBe(0);
  });
});

describe('roundToStep', () => {
  it('floors an amount onto the lot grid', () => {
    // 0.123456789 BTC on a 0.0001 lot grid must never round UP: that would buy
    // more than the user asked for.
    expect(roundToStep(0.123456789, 0.0001, 'floor')).toBe(0.1234);
    expect(roundToStep(1.99999, 0.001, 'floor')).toBe(1.999);
  });

  it('leaves values already on the grid untouched', () => {
    expect(roundToStep(0.5, 0.0001)).toBe(0.5);
    expect(roundToStep(87000, 0.01)).toBe(87000);
  });

  it('absorbs accumulated binary-float noise', () => {
    // Three "+" clicks of 0.1 in the quantity stepper produce this exact value.
    // Raw, it is not a multiple of the lot size and the venue rejects it.
    const threeClicks = 0.1 + 0.1 + 0.1;
    expect(threeClicks).toBe(0.30000000000000004);
    expect(roundToStep(threeClicks, 0.1, 'floor')).toBe(0.3);
  });

  it('does not produce new float noise in its own result', () => {
    // 0.07 / 0.01 is 7.000000000000001 as a raw double.
    expect(roundToStep(0.07, 0.01, 'floor')).toBe(0.07);
    expect(roundToStep(0.29, 0.01, 'floor')).toBe(0.29);
  });

  it('rounds a price in the direction that cannot worsen the fill', () => {
    // Buy floors (never bid higher than intended), sell ceils (never ask lower).
    expect(roundToStep(87000.126, 0.01, 'floor')).toBe(87000.12);
    expect(roundToStep(87000.126, 0.01, 'ceil')).toBe(87000.13);
    expect(roundToStep(87000.125, 0.01, 'nearest')).toBe(87000.13);
  });

  it('does not ceil a value that is already exact', () => {
    expect(roundToStep(87000.12, 0.01, 'ceil')).toBe(87000.12);
  });

  it('collapses zero and negative input to 0', () => {
    // A size that floors below one lot must become 0 so validation rejects it,
    // rather than silently becoming one whole lot.
    expect(roundToStep(0.00005, 0.0001, 'floor')).toBe(0);
    expect(roundToStep(0, 0.0001)).toBe(0);
    expect(roundToStep(-1, 0.0001)).toBe(0);
  });

  it('returns the value unchanged for an unusable step', () => {
    expect(roundToStep(1.5, 0)).toBe(1.5);
    expect(roundToStep(1.5, NaN)).toBe(1.5);
  });

  it('handles satoshi-grade tick sizes', () => {
    expect(roundToStep(0.123456789, 1e-8, 'floor')).toBe(0.12345678);
  });

  it('refuses a step finer than it can represent instead of snapping to a coarser grid (#115)', () => {
    // Capping at 12 decimals used to turn a 5e-13 grid into a 1e-12 one.
    expect(() => roundToStep(1, 5e-13, 'floor')).toThrow(RangeError);
    expect(() => roundToStep(1, 5e-13, 'floor')).toThrow(/step size 5e-13/);
    // 12 decimals is still fine.
    expect(roundToStep(0.123456789012, 1e-12, 'floor')).toBe(0.123456789012);
    expect(roundToStep(3e-12, 2e-12, 'floor')).toBe(2e-12);
  });

  it('snaps a large noisy price rather than passing it through raw (#115)', () => {
    // One "+" click of 0.1 on a 100000.1 price leaves 11 decimals of noise.
    // Scaling by 1e11 left the safe-integer range and the raw value went out.
    const clicked = 100000.1 + 0.1;
    expect(clicked).toBe(100000.20000000001);
    expect(roundToStep(clicked, 0.01, 'floor')).toBe(100000.2);
    expect(roundToStep(clicked, 0.01, 'ceil')).toBe(100000.2);
  });

  it('refuses a value too large to snap at the step precision (#115)', () => {
    // 1e12 with 8 step decimals needs 1e20, past the safe-integer range.
    expect(() => roundToStep(1e12, 1e-8, 'floor')).toThrow(RangeError);
  });
});

describe('isUsableStep / safeStep', () => {
  it('accepts real tick sizes', () => {
    expect(isUsableStep(0.0001)).toBe(true);
    expect(isUsableStep(1e-8)).toBe(true);
    // A whole-unit lot (some contract markets) is legitimate.
    expect(isUsableStep(1)).toBe(true);
  });

  it('rejects digit counts masquerading as tick sizes', () => {
    // ccxt reports precision.amount = 8 on SIGNIFICANT_DIGITS venues (Bitfinex).
    // Treating that as an increment makes one stepper click worth 8 BTC.
    expect(isUsableStep(8)).toBe(false);
    expect(isUsableStep(5)).toBe(false);
    expect(safeStep(8)).toBeUndefined();
    expect(safeStep(0.0001)).toBe(0.0001);
  });

  it('rejects absent and non-finite steps', () => {
    expect(isUsableStep(undefined)).toBe(false);
    expect(isUsableStep(null)).toBe(false);
    expect(isUsableStep(0)).toBe(false);
    expect(isUsableStep(Infinity)).toBe(false);
  });
});

describe('notionalValue', () => {
  it('strips multiplication noise', () => {
    // Raw: 87000.12 * 0.3 === 26100.035999999997
    expect(notionalValue(0.3, 87000.12)).toBe(26100.036);
  });

  it('computes the quote value of a size', () => {
    expect(notionalValue(0.0001, 87000)).toBe(8.7);
    expect(notionalValue(2, 50)).toBe(100);
  });

  it('returns 0 for invalid input', () => {
    expect(notionalValue(0, 87000)).toBe(0);
    expect(notionalValue(1, 0)).toBe(0);
    expect(notionalValue(NaN, 87000)).toBe(0);
  });
});

describe('generateClientOrderId', () => {
  it('produces a 32-char alphanumeric key within exchange limits', () => {
    const id = generateClientOrderId();
    // OKX caps clientOrderId at 32 alphanumeric characters — the tightest of the
    // common limits, so satisfying it satisfies the rest.
    expect(id).toHaveLength(32);
    expect(id).toMatch(/^[a-z0-9]{32}$/);
  });

  it('is unique per call', () => {
    const ids = new Set(Array.from({ length: 500 }, generateClientOrderId));
    expect(ids.size).toBe(500);
  });
});

describe('retargetReset', () => {
  it('clears amount and absolute prices and reports that something was typed', () => {
    const r = retargetReset(
      { amount: 0.5, price: 65000, stopPrice: undefined, takeProfitPrice: 70000, stopLossPrice: undefined },
      { stopLoss: { enabled: true, price: 60000, percentage: 2 }, takeProfit: { enabled: true, price: 70000 } },
    );
    expect(r.hadEntry).toBe(true);
    expect(r.form).toEqual({ amount: 0, price: undefined, stopPrice: undefined, takeProfitPrice: undefined, stopLossPrice: undefined });
    expect(r.advanced).toEqual({
      stopLoss: { enabled: true, price: undefined, percentage: 2, trailingAmount: undefined },
      takeProfit: { enabled: true, price: undefined },
    });
  });

  it('reports no entry for an empty form and leaves percentage-only SL/TP alone', () => {
    const r = retargetReset({ amount: 0 }, { stopLoss: { enabled: true, percentage: 2 } });
    expect(r.hadEntry).toBe(false);
    expect(r.advanced).toBeNull();
  });
});

describe('decimal drafts', () => {
  it('accepts in-progress decimals and rejects the rest', () => {
    for (const s of ['', '0', '0.', '.5', '12,5', '0.000']) expect(isDecimalDraft(s)).toBe(true);
    for (const s of ['-1', '1e5', '1.2.3', 'abc', '1 2']) expect(isDecimalDraft(s)).toBe(false);
  });

  it('parses drafts, with a comma separator', () => {
    expect(parseDecimalDraft('')).toBeUndefined();
    expect(parseDecimalDraft('.')).toBeUndefined();
    expect(parseDecimalDraft('0.')).toBe(0);
    expect(parseDecimalDraft('12,5')).toBe(12.5);
  });

  it('formats numbers in plain notation', () => {
    expect(formatDecimal(1e-8)).toBe('0.00000001');
    expect(formatDecimal(65000)).toBe('65000');
    expect(formatDecimal(0)).toBe('');
    expect(formatDecimal(undefined)).toBe('');
  });
});

describe('fee headroom helpers (#76)', () => {
  it('falls back to the default rate only when the venue gives none', () => {
    expect(feeRateOrDefault(undefined)).toBe(0.001);
    expect(feeRateOrDefault(-1)).toBe(0.001);
    expect(feeRateOrDefault(0)).toBe(0);
    expect(feeRateOrDefault(0.00075)).toBe(0.00075);
  });

  it('adds the fee to the buy cost without float noise', () => {
    expect(buyCostWithFee(870, 0.001)).toBe(870.87);
    expect(buyCostWithFee(0, 0.001)).toBe(0);
  });

  it('floors the max buy onto the lot grid after the fee', () => {
    expect(maxBuyAmount(100000, 87000, 0.001, 0.0001)).toBe(1.1482);
    expect(maxBuyAmount(100, 0, 0.001, 0.0001)).toBe(0);
    expect(maxBuyAmount(1000, 100, 0, undefined)).toBe(10);
  });
});
