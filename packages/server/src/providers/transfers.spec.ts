import { describe, it, expect, vi } from 'vitest';
import ccxt from 'ccxt';
import {
  balanceParamsFor,
  labelOf,
  listTransferAccounts,
  readTransferBalances,
  runTransfer,
  toTransferResult,
  validateTransfer,
} from './transfers';

/**
 * #49: wallet lists come from ccxt's own exchange classes (offline, no network),
 * so a ccxt upgrade that renames accounts shows up here. The transfer itself is
 * only ever called on fakes.
 */

const ids = (id: string) => listTransferAccounts(new (ccxt as any)[id]()).accounts.map(a => a.id);

describe('listTransferAccounts', () => {
  it('folds binance aliases into one entry per wallet', () => {
    const r = listTransferAccounts(new (ccxt as any).binance());
    expect(r.supported).toBe(true);
    expect(r.accounts).toEqual([
      { id: 'spot', label: 'Spot' },
      { id: 'funding', label: 'Funding' },
      { id: 'linear', label: 'USD-margined futures' },
      { id: 'inverse', label: 'Coin-margined futures' },
      { id: 'cross', label: 'Cross margin' },
      { id: 'option', label: 'Options' },
    ]);
  });

  it('shows okx as its two real wallets', () => {
    expect(ids('okx')).toEqual(['trading', 'funding']);
  });

  it('keeps the bybit unified and funding wallets', () => {
    expect(ids('bybit')).toEqual(expect.arrayContaining(['unified', 'funding', 'spot', 'contract']));
  });

  it('is not supported without named wallets', () => {
    const r = listTransferAccounts({ has: { transfer: true }, options: {} });
    expect(r).toEqual({ supported: false, accounts: [] });
  });

  it('is not supported when ccxt has no transfer for the exchange', () => {
    const r = listTransferAccounts({ has: { transfer: false }, options: { accountsByType: { spot: 'A', funding: 'B' } } });
    expect(r.supported).toBe(false);
    expect(r.accounts).toHaveLength(2);
  });

  it('tells apart two wallets that would share a label', () => {
    const r = listTransferAccounts({ has: { transfer: true }, options: { accountsByType: { future: 'A', futures: 'B' } } });
    expect(r.accounts.map(a => a.label)).toEqual(['Futures (future)', 'Futures (futures)']);
  });
});

describe('labelOf', () => {
  it('names unknown keys readably', () => {
    expect(labelOf('copy_trading')).toBe('Copy trading');
    expect(labelOf('linear')).toBe('USD-margined futures');
  });
});

describe('balanceParamsFor', () => {
  it('maps wallet names to fetchBalance params', () => {
    expect(balanceParamsFor('linear')).toEqual({ type: 'swap', subType: 'linear' });
    expect(balanceParamsFor('inverse')).toEqual({ type: 'swap', subType: 'inverse' });
    expect(balanceParamsFor('cross')).toEqual({ type: 'margin', marginMode: 'cross' });
    expect(balanceParamsFor('isolated')).toEqual({ type: 'margin', marginMode: 'isolated' });
    expect(balanceParamsFor('funding')).toEqual({ type: 'funding' });
    expect(balanceParamsFor('unified')).toEqual({ type: 'unified' });
  });
});

describe('readTransferBalances', () => {
  it('keeps positive free amounts and asks for the right wallet', async () => {
    const fetchBalance = vi.fn(async () => ({ free: { USDT: 120.5, BTC: 0, ETH: '0.25', XRP: null } }));
    const out = await readTransferBalances({ fetchBalance }, 'linear');
    expect(fetchBalance).toHaveBeenCalledWith({ type: 'swap', subType: 'linear' });
    expect(out).toEqual({ USDT: 120.5, ETH: 0.25 });
  });

  it('answers an empty map when the wallet is empty', async () => {
    expect(await readTransferBalances({ fetchBalance: async () => ({}) }, 'spot')).toEqual({});
  });
});

const accounts = {
  supported: true,
  accounts: [
    { id: 'spot', label: 'Spot' },
    { id: 'linear', label: 'USD-margined futures' },
  ],
};
const ok = { code: 'USDT', amount: 10, fromAccount: 'spot', toAccount: 'linear' };

describe('validateTransfer', () => {
  it('passes a well-formed request', () => {
    expect(validateTransfer(ok, accounts)).toBeNull();
  });

  it('rejects bad requests with a readable reason', () => {
    expect(validateTransfer(ok, { ...accounts, supported: false })).toMatch(/does not support transfers/);
    expect(validateTransfer({ ...ok, code: ' ' }, accounts)).toBe('Currency is required');
    expect(validateTransfer({ ...ok, amount: 0 }, accounts)).toBe('Amount must be greater than zero');
    expect(validateTransfer({ ...ok, amount: Number.NaN }, accounts)).toBe('Amount must be greater than zero');
    expect(validateTransfer({ ...ok, toAccount: 'spot' }, accounts)).toBe('Source and target accounts must differ');
    expect(validateTransfer({ ...ok, fromAccount: 'margin' }, accounts)).toBe('Unknown account: margin');
    expect(validateTransfer({ ...ok, toAccount: 'option' }, accounts)).toBe('Unknown account: option');
  });
});

describe('toTransferResult', () => {
  it('converts the exchange answer, time in microseconds', () => {
    expect(toTransferResult({ id: 123, status: 'ok', currency: 'USDT', amount: 10, timestamp: 1_797_389_065_997 }, ok)).toEqual({
      id: '123',
      status: 'ok',
      code: 'USDT',
      amount: 10,
      fromAccount: 'spot',
      toAccount: 'linear',
      timestampUs: 1_797_389_065_997_000,
    });
  });

  it('falls back to the request when the exchange says little', () => {
    expect(toTransferResult(undefined, ok)).toEqual({ ...ok, id: undefined, status: undefined, timestampUs: undefined });
  });
});

describe('runTransfer', () => {
  it('hands the request to ccxt transfer() as is', async () => {
    const transfer = vi.fn(async () => ({ id: 'T1', status: 'ok' }));
    const res = await runTransfer({ transfer }, ok);
    expect(transfer).toHaveBeenCalledWith('USDT', 10, 'spot', 'linear');
    expect(res).toMatchObject({ id: 'T1', status: 'ok', code: 'USDT', amount: 10 });
  });
});
