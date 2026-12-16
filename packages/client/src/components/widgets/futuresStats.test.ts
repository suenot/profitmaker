import { describe, expect, it } from 'vitest';
import type { FuturesStats } from '@profitmaker/types';
import {
  annualizedFundingPercent,
  basisPercent,
  cleanError,
  formatAge,
  formatCompact,
  formatCountdown,
  formatFundingRate,
  formatSignedPercent,
  openInterestUnits,
  sectionNote,
} from './futuresStats';

const S = 1_000_000; // µs per second
const base: FuturesStats = { symbol: 'BTC/USDT:USDT', requestedSymbol: 'BTC/USDT', kind: 'swap', asOfUs: 0, unsupported: [], failed: [] };

describe('futuresStats helpers', () => {
  it('formats funding as a signed percent per interval', () => {
    expect(formatFundingRate(0.0001)).toBe('+0.0100%');
    expect(formatFundingRate(-0.00000567)).toBe('−0.0006%');
    expect(formatFundingRate(undefined)).toBe('—');
    expect(formatSignedPercent(0)).toBe('0.00%');
  });

  it('annualizes only with a known interval', () => {
    // 0.01% every 8h = 3 a day × 365 = 10.95% a year
    expect(annualizedFundingPercent(0.0001, 8)).toBeCloseTo(10.95, 6);
    expect(annualizedFundingPercent(0.0001, undefined)).toBeUndefined();
  });

  it('measures basis of mark over index', () => {
    expect(basisPercent(101, 100)).toBeCloseTo(1, 9);
    expect(basisPercent(undefined, 100)).toBeUndefined();
    expect(basisPercent(1, 0)).toBeUndefined();
  });

  it('counts down in h:m:s, then days', () => {
    expect(formatCountdown(5 * 3600 * S + 27 * 60 * S + 3 * S, 0)).toBe('05:27:03');
    expect(formatCountdown(10 * 86_400 * S + 4 * 3600 * S, 0)).toBe('10d 4h');
    expect(formatCountdown(0, 5)).toBe('settling');
    expect(formatCountdown(undefined, 0)).toBe('—');
  });

  it('compacts big numbers', () => {
    expect(formatCompact(4_913_396_304)).toBe('4.91B');
    expect(formatCompact(110_361.579)).toBe('110.36K');
    expect(formatCompact(812.5)).toBe('813');
    expect(formatCompact(0.5)).toBe('0.5000');
  });

  it('reads open interest in coins for linear and contracts for inverse', () => {
    expect(openInterestUnits({ ...base, linear: true, base: 'BTC', contractSize: 0.01, openInterest: 3_000_000 })).toEqual({ amount: 30_000, unit: 'BTC' });
    expect(openInterestUnits({ ...base, linear: false, base: 'BTC', contractSize: 100, openInterest: 5 })).toEqual({ amount: 5, unit: 'contracts' });
    expect(openInterestUnits(base)).toBeUndefined();
  });

  it('says how old the snapshot is', () => {
    expect(formatAge(0, 2 * S)).toBe('updated just now');
    expect(formatAge(0, 42 * S)).toBe('updated 42s ago');
    expect(formatAge(0, 125 * S)).toBe('updated 2m ago');
  });

  it('explains empty sections', () => {
    const s = { ...base, unsupported: ['openInterest' as const], failed: ['fundingRate' as const] };
    expect(sectionNote(s, 'openInterest', 'kraken')).toBe('Not offered by kraken');
    expect(sectionNote(s, 'fundingRate', 'kraken')).toBe('Failed to load, retrying');
    expect(sectionNote(s, 'ticker', 'kraken')).toBeUndefined();
  });

  it('drops the transport prefix from server errors', () => {
    expect(cleanError('Server error 404: binance has no perpetual or futures market for FOO/BAR')).toBe('binance has no perpetual or futures market for FOO/BAR');
  });
});
