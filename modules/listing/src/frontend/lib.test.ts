import { describe, expect, it } from 'vitest';
import { defaultLiveConfig, formatTime, passFilters, rowTime, sortByTime, startsTitle } from './lib';
import type { ModuleListing } from '../shared/types';

const L = (over: Partial<ModuleListing> = {}): ModuleListing => ({
  id: 1, exchange: 'binance', symbol: 'DOGE', fullName: 'Dogecoin', type: 'listing',
  title: 't', url: null, listedAt: null, detectedAt: null, source: null, ...over,
});

describe('passFilters', () => {
  it('passes everything with default config', () => {
    expect(passFilters(L(), defaultLiveConfig())).toBe(true);
  });
  it('filters by exchange', () => {
    expect(passFilters(L({ exchange: 'okx' }), { ...defaultLiveConfig(), exchanges: ['binance'] })).toBe(false);
    expect(passFilters(L({ exchange: 'okx' }), { ...defaultLiveConfig(), exchanges: ['okx', 'bybit'] })).toBe(true);
  });
  it('filters by type', () => {
    expect(passFilters(L({ type: 'new-pair' }), { ...defaultLiveConfig(), types: ['listing'] })).toBe(false);
  });
});

describe('formatTime', () => {
  it('formats HH:MM:SS local', () => {
    const now = new Date(2026, 7, 23, 12, 0, 0);
    expect(formatTime(new Date(2026, 7, 23, 10, 30, 5).toISOString(), now)).toMatch(/^\d{1,2}:\d{2}:\d{2}$/);
  });
  it('empty for null', () => { expect(formatTime(null)).toBe(''); });
  it('adds the date for a row that is not from today', () => {
    const now = new Date(2026, 11, 26, 12, 0, 0);
    const today = formatTime(new Date(2026, 11, 26, 6, 0, 0).toISOString(), now);
    const earlier = formatTime(new Date(2026, 11, 22, 6, 0, 0).toISOString(), now);
    expect(today).toMatch(/^\d{1,2}:\d{2}:\d{2}$/);
    expect(earlier).not.toMatch(/^\d{1,2}:\d{2}:\d{2}$/);
    expect(earlier).toMatch(/\d{1,2}:\d{2}:\d{2}$/);
    expect(earlier).toContain('22');
  });
});

describe('sortByTime', () => {
  it('orders by the time a row shows, newest first, whatever the arrival order', () => {
    const a = L({ id: 1, detectedAt: '2026-12-26T15:12:00Z' });
    const b = L({ id: 2, detectedAt: null, listedAt: '2026-12-26T06:00:00Z' });
    const c = L({ id: 3, detectedAt: '2026-12-26T12:26:00Z', listedAt: '2026-12-26T23:00:00Z' });
    expect(rowTime(c)).toBe('2026-12-26T12:26:00Z');
    expect(sortByTime([b, c, a]).map((l) => l.id)).toEqual([1, 3, 2]);
  });
  it('puts rows without a time last and keeps equal times in place', () => {
    const none = L({ id: 1 });
    const x = L({ id: 2, detectedAt: '2026-12-26T10:00:00Z' });
    const y = L({ id: 3, detectedAt: '2026-12-26T10:00:00Z' });
    expect(sortByTime([none, x, y]).map((l) => l.id)).toEqual([2, 3, 1]);
  });
});

describe('startsTitle', () => {
  it('names the date even when the listing starts today', () => {
    const detected = new Date();
    detected.setHours(0, 0, 0, 0);
    const listed = new Date(detected.getTime() + 60_000);
    const title = startsTitle(L({ detectedAt: detected.toISOString(), listedAt: listed.toISOString() }));
    expect(title).toContain(listed.toLocaleDateString([], { month: 'short', day: 'numeric' }));
  });
  it('is empty when the listing is not later than the detection', () => {
    expect(startsTitle(L({ detectedAt: '2026-12-26T12:00:00Z', listedAt: '2026-12-26T11:00:00Z' }))).toBeUndefined();
  });
});
