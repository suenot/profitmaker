import { describe, it, expect } from 'vitest';
import { tradeBlock } from './tradeGate';

describe('tradeBlock (#208)', () => {
  const full = { account: 'acc-1', exchange: 'binance', market: 'spot', tradingPair: 'ETH/USDT' };

  it('lets a group with an account and a full instrument trade', () => {
    expect(tradeBlock(full)).toBeNull();
  });

  it('blocks a missing group or a group without an account', () => {
    expect(tradeBlock(undefined)).toBe('account');
    expect(tradeBlock({ ...full, account: null })).toBe('account');
    expect(tradeBlock({ ...full, account: '' })).toBe('account');
  });

  it('blocks an incomplete instrument instead of trading the display default', () => {
    for (const key of ['exchange', 'market', 'tradingPair'] as const) {
      expect(tradeBlock({ ...full, [key]: null })).toBe('instrument');
      expect(tradeBlock({ ...full, [key]: undefined })).toBe('instrument');
      expect(tradeBlock({ ...full, [key]: '' })).toBe('instrument');
    }
  });
});
