import { describe, expect, it } from 'vitest';
import { amountProblem, assetOptions, defaultPair, formatAmount, pickWallet } from './transfer';

describe('assetOptions', () => {
  it('lists held assets, stablecoins first', () => {
    expect(assetOptions({ ETH: 1, BTC: 0.5, USDC: 10, USDT: 120.5, DOGE: 0 }).map(a => a.code)).toEqual([
      'USDT',
      'USDC',
      'BTC',
      'ETH',
    ]);
  });

  it('is empty for an empty or missing wallet', () => {
    expect(assetOptions({})).toEqual([]);
    expect(assetOptions(null)).toEqual([]);
  });
});

describe('amountProblem', () => {
  it('accepts an amount within the balance', () => {
    expect(amountProblem(10, 120.5)).toBeNull();
    expect(amountProblem(120.5, 120.5)).toBeNull();
  });

  it('names what is wrong', () => {
    expect(amountProblem(undefined, 10)).toBe('Enter an amount');
    expect(amountProblem(0, 10)).toBe('Enter an amount');
    expect(amountProblem(-1, 10)).toBe('Enter an amount');
    expect(amountProblem(10.01, 10)).toBe('More than available');
  });
});

describe('pickWallet', () => {
  const cur = { from: 'spot', to: 'funding' };

  it('changes one side', () => {
    expect(pickWallet('from', 'linear', cur)).toEqual({ from: 'linear', to: 'funding' });
    expect(pickWallet('to', 'linear', cur)).toEqual({ from: 'spot', to: 'linear' });
  });

  it('swaps when the other side is picked', () => {
    expect(pickWallet('from', 'funding', cur)).toEqual({ from: 'funding', to: 'spot' });
    expect(pickWallet('to', 'spot', cur)).toEqual({ from: 'funding', to: 'spot' });
  });
});

describe('defaultPair', () => {
  it('takes the first two wallets', () => {
    expect(defaultPair([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }])).toEqual({ from: 'a', to: 'b' });
    expect(defaultPair([])).toEqual({ from: '', to: '' });
  });
});

describe('formatAmount', () => {
  it('keeps small amounts readable', () => {
    expect(formatAmount(0.00000123)).toBe('0.00000123');
    expect(formatAmount(12345.5)).toBe('12,345.5');
    expect(formatAmount(undefined)).toBe('0');
  });
});
