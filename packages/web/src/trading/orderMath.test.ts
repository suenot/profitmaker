import { describe, expect, it } from 'vitest';
import {
  clientOrderId,
  decimalPlaces,
  formatDecimal,
  isDecimalDraft,
  isStep,
  maxBuyAmount,
  parseDecimalDraft,
  product,
  roundToStep,
  withFee,
} from './orderMath';

describe('decimalPlaces', () => {
  it('counts decimals in plain and exponent notation', () => {
    expect(decimalPlaces(1)).toBe(0);
    expect(decimalPlaces(0.0001)).toBe(4);
    expect(decimalPlaces(87000.12)).toBe(2);
    expect(decimalPlaces(1e-8)).toBe(8);
    expect(decimalPlaces(1.25e-7)).toBe(9);
    expect(decimalPlaces(Infinity)).toBe(0);
    expect(decimalPlaces(NaN)).toBe(0);
  });
});

describe('roundToStep', () => {
  it('floors an amount onto the lot grid and keeps values already on it', () => {
    expect(roundToStep(0.123456789, 0.0001, 'floor')).toBe(0.1234);
    expect(roundToStep(1.99999, 0.001, 'floor')).toBe(1.999);
    expect(roundToStep(0.5, 0.0001)).toBe(0.5);
    expect(roundToStep(87000, 0.01)).toBe(87000);
  });

  it('absorbs float noise and makes none of its own', () => {
    expect(roundToStep(0.1 + 0.1 + 0.1, 0.1, 'floor')).toBe(0.3);
    expect(roundToStep(0.07, 0.01, 'floor')).toBe(0.07);
    expect(roundToStep(0.29, 0.01, 'floor')).toBe(0.29);
  });

  it('rounds a price in the direction that cannot worsen the fill', () => {
    expect(roundToStep(87000.126, 0.01, 'floor')).toBe(87000.12);
    expect(roundToStep(87000.126, 0.01, 'ceil')).toBe(87000.13);
    expect(roundToStep(87000.125, 0.01, 'nearest')).toBe(87000.13);
    expect(roundToStep(87000.12, 0.01, 'ceil')).toBe(87000.12);
  });

  it('uses steps above 1 as they are (a 5-dollar tick, a 10-contract lot)', () => {
    expect(roundToStep(88383, 5, 'floor')).toBe(88380);
    expect(roundToStep(88383, 5, 'ceil')).toBe(88385);
    expect(roundToStep(37, 10, 'floor')).toBe(30);
  });

  it('collapses zero and negative input to 0 and passes an unusable step', () => {
    expect(roundToStep(0.00005, 0.0001, 'floor')).toBe(0);
    expect(roundToStep(-1, 0.0001)).toBe(0);
    expect(roundToStep(1.5, 0)).toBe(1.5);
    expect(roundToStep(1.5, NaN)).toBe(1.5);
  });

  it('handles satoshi steps and refuses what it cannot represent', () => {
    expect(roundToStep(0.123456789, 1e-8, 'floor')).toBe(0.12345678);
    expect(() => roundToStep(1, 5e-13, 'floor')).toThrow(RangeError);
    expect(roundToStep(0.123456789012, 1e-12, 'floor')).toBe(0.123456789012);
    expect(() => roundToStep(1e12, 1e-8, 'floor')).toThrow(RangeError);
  });

  it('keeps a remainder finer than its scale for floor and ceil', () => {
    expect(roundToStep(0.0000000199999, 1e-8, 'floor')).toBe(1e-8);
    expect(roundToStep(0.0000000199999, 1e-8, 'ceil')).toBe(2e-8);
    expect(roundToStep(0.0000000199999, 1e-8, 'nearest')).toBe(2e-8);
    // Below the midpoint stays down; a remainder of 1e-15 above a tick is a real one for ceil.
    expect(roundToStep(2.99e-12, 2e-12, 'nearest')).toBe(2e-12);
    expect(roundToStep(0.001234560000001, 1e-8, 'ceil')).toBe(0.00123457);
    expect(roundToStep(0.001234560000001, 1e-8, 'floor')).toBe(0.00123456);
  });

  it('snaps a large noisy price instead of passing it raw', () => {
    const clicked = 100000.1 + 0.1;
    expect(roundToStep(clicked, 0.01, 'floor')).toBe(100000.2);
    expect(roundToStep(clicked, 0.01, 'ceil')).toBe(100000.2);
  });
});

describe('isStep', () => {
  it('accepts any positive finite step and nothing else', () => {
    expect(isStep(0.0001)).toBe(true);
    expect(isStep(5)).toBe(true);
    for (const v of [0, -1, NaN, Infinity, null, undefined]) expect(isStep(v)).toBe(false);
  });
});

describe('money helpers', () => {
  it('multiplies without noise', () => {
    expect(product(0.3, 87000.12)).toBe(26100.036);
    expect(product(0.0001, 87000)).toBe(8.7);
    expect(product(0, 87000)).toBe(0);
    expect(product(NaN, 1)).toBe(0);
  });

  it('adds the fee to a buy and floors the largest buy after it', () => {
    expect(withFee(870, 0.001)).toBe(870.87);
    expect(withFee(0, 0.001)).toBe(0);
    expect(maxBuyAmount(100000, 87000, 0.001, 0.0001)).toBe(1.1482);
    expect(maxBuyAmount(100, 0, 0.001, 0.0001)).toBe(0);
    expect(maxBuyAmount(1000, 100, 0, null)).toBe(10);
  });
});

describe('clientOrderId', () => {
  it('is 32 lowercase hex characters and unique per call', () => {
    expect(clientOrderId()).toMatch(/^[a-f0-9]{32}$/);
    expect(new Set(Array.from({ length: 500 }, clientOrderId)).size).toBe(500);
  });
});

describe('decimal drafts', () => {
  it('accepts in-progress decimals and rejects the rest', () => {
    for (const s of ['', '0', '0.', '.5', '12,5', '0.000']) expect(isDecimalDraft(s)).toBe(true);
    for (const s of ['-1', '1e5', '1.2.3', 'abc', '1 2']) expect(isDecimalDraft(s)).toBe(false);
  });

  it('parses drafts with either separator and formats in plain notation', () => {
    expect(parseDecimalDraft('')).toBeUndefined();
    expect(parseDecimalDraft('.')).toBeUndefined();
    expect(parseDecimalDraft('0.')).toBe(0);
    expect(parseDecimalDraft('12,5')).toBe(12.5);
    expect(formatDecimal(1e-8)).toBe('0.00000001');
    expect(formatDecimal(65000)).toBe('65000');
    expect(formatDecimal(0)).toBe('');
    expect(formatDecimal(undefined)).toBe('');
  });
});
