import { describe, expect, it } from 'vitest';
import type { Trade } from '@profitmaker/types';
import { defaultTradesFilters } from '../../store/tradesWidgetStore';
import { newestEdge, newestTrade, processTrades, type TradesViewOptions } from './tradesView';

const t = (id: string, timestamp: number, price: number, amount: number, side: 'buy' | 'sell'): Trade =>
  ({ id, timestamp, price, amount, side });

const raw: Trade[] = [
  t('a', 1, 100, 1, 'buy'),
  t('b', 2, 101, 5, 'sell'),
  t('c', 3, 99, 2, 'buy'),
  t('d', 4, 102, 0.5, 'sell'),
];

const base: TradesViewOptions = {
  filters: defaultTradesFilters,
  sortBy: 'timestamp',
  sortOrder: 'desc',
  mergeSamePrice: false,
  limit: 0,
};
const ids = (rows: Trade[]) => rows.map(r => r.id).join('');

describe('processTrades (#78)', () => {
  it('shows newest first by default and does not mutate the input', () => {
    const copy = [...raw];
    expect(ids(processTrades(raw, base))).toBe('dcba');
    expect(raw).toEqual(copy);
  });

  it('filters by side', () => {
    expect(ids(processTrades(raw, { ...base, filters: { ...defaultTradesFilters, side: 'buy' } }))).toBe('ca');
    expect(ids(processTrades(raw, { ...base, filters: { ...defaultTradesFilters, side: 'sell' } }))).toBe('db');
  });

  it('filters by price and amount bounds, inclusive', () => {
    const filters = { ...defaultTradesFilters, minPrice: '100', maxPrice: '101', minAmount: '1' };
    expect(ids(processTrades(raw, { ...base, filters }))).toBe('ba');
    expect(ids(processTrades(raw, { ...base, filters: { ...defaultTradesFilters, maxAmount: '1' } }))).toBe('da');
  });

  it('ignores empty, blank and unparsable bounds', () => {
    const filters = { ...defaultTradesFilters, minPrice: '  ', maxPrice: 'abc', minAmount: '' };
    expect(ids(processTrades(raw, { ...base, filters }))).toBe('dcba');
  });

  it('sorts by price and amount in both orders', () => {
    expect(ids(processTrades(raw, { ...base, sortBy: 'price', sortOrder: 'asc' }))).toBe('cabd');
    expect(ids(processTrades(raw, { ...base, sortBy: 'price', sortOrder: 'desc' }))).toBe('dbac');
    expect(ids(processTrades(raw, { ...base, sortBy: 'amount', sortOrder: 'desc' }))).toBe('bcad');
    expect(ids(processTrades(raw, { ...base, sortOrder: 'asc' }))).toBe('abcd');
  });

  it('caps newest-first and size-ordered tapes from the top', () => {
    expect(ids(processTrades(raw, { ...base, limit: 2 }))).toBe('dc');
    expect(ids(processTrades(raw, { ...base, sortBy: 'amount', limit: 2 }))).toBe('bc');
  });

  it('caps an oldest-first tape from the bottom, keeping the newest prints', () => {
    expect(ids(processTrades(raw, { ...base, sortOrder: 'asc', limit: 2 }))).toBe('cd');
  });

  it('merges consecutive prints at one price and side after filtering', () => {
    const sweep = [t('x', 1, 50, 1, 'buy'), t('y', 2, 50, 2, 'buy'), t('z', 3, 51, 1, 'sell')];
    const rows = processTrades(sweep, { ...base, mergeSamePrice: true });
    expect(rows.map(r => [r.price, r.amount, r.timestamp])).toEqual([[51, 1, 3], [50, 3, 2]]);
  });
});

describe('newestEdge / newestTrade', () => {
  it('maps the time order to the edge that holds the newest print', () => {
    expect(newestEdge('timestamp', 'desc')).toBe('top');
    expect(newestEdge('timestamp', 'asc')).toBe('bottom');
    expect(newestEdge('price', 'desc')).toBeNull();
    expect(newestEdge('amount', 'asc')).toBeNull();
  });

  it('finds the latest print in any order', () => {
    expect(newestTrade(processTrades(raw, { ...base, sortBy: 'price' }))?.id).toBe('d');
    expect(newestTrade([])).toBeUndefined();
  });
});
