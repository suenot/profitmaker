import { describe, expect, it } from 'vitest';
import type { FuturesStats } from '@profitmaker/types/contract';
import { formatPrice } from '../format';
import {
  annualizedFundingPercent,
  basisPercent,
  errorText,
  formatAge,
  formatCompact,
  formatCountdown,
  formatFundingRate,
  formatSignedPercent,
  openInterestUnits,
  sectionNote,
  signClass,
} from './stats';

const S = 1_000_000; // µs per second
const base = {
  exchange: 'binance',
  market: 'futures',
  symbol: 'BTC/USDT:USDT',
  requested_symbol: 'BTC/USDT',
  kind: 'swap',
  ts_us: 0,
  ts_precision: 'ms',
  unsupported: [],
  failed: [],
} as unknown as FuturesStats;

describe('futures stats helpers', () => {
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
    expect(openInterestUnits({ ...base, linear: true, base: 'BTC', contract_size: 0.01, open_interest: 3_000_000 })).toEqual({ amount: 30_000, unit: 'BTC' });
    expect(openInterestUnits({ ...base, linear: false, base: 'BTC', contract_size: 100, open_interest: 5 })).toEqual({ amount: 5, unit: 'contracts' });
    expect(openInterestUnits(base)).toBeUndefined();
  });

  it('says how old the snapshot is', () => {
    expect(formatAge(0, 2 * S)).toBe('updated just now');
    expect(formatAge(0, 42 * S)).toBe('updated 42s ago');
    expect(formatAge(0, 125 * S)).toBe('updated 2m ago');
  });

  it('explains empty sections', () => {
    const s = { ...base, unsupported: ['open_interest' as const], failed: ['funding_rate' as const] };
    expect(sectionNote(s, 'open_interest', 'kraken')).toBe('Not offered by kraken');
    expect(sectionNote(s, 'funding_rate', 'kraken')).toBe('Failed to load, retrying');
    expect(sectionNote(s, 'ticker', 'kraken')).toBeUndefined();
  });

  it('prints prices by their size, as the React client', () => {
    expect(formatPrice(88_379.32)).toBe('88,379.32');
    expect(formatPrice(1.23456)).toBe('1.2346');
    expect(formatPrice(0.0123456)).toBe('0.012346');
    expect(formatPrice(0.00012345)).toBe('0.00012345');
    expect(formatPrice(0)).toBe('0.00');
  });

  it('colors signs with the terminal price colors', () => {
    expect(signClass(0.1)).toBe('pm-up-text');
    expect(signClass(-0.1)).toBe('pm-down-text');
    expect(signClass(0)).toBe('');
    expect(signClass(undefined)).toBe('');
    expect(errorText(new Error('binance has no perpetual or futures market for FOO/BAR'))).toBe('binance has no perpetual or futures market for FOO/BAR');
  });
});
