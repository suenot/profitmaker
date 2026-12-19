import { describe, expect, it } from 'vitest';
import ccxt from 'ccxt';
import { ContractError, allowsFailover, countsAgainstHealth, toContractError } from './errors';

const named = (name: string, message = 'boom') => Object.assign(new Error(message), { name });

describe('toContractError', () => {
  it.each([
    [new (ccxt as any).BadSymbol('binance does not have market symbol X'), 'BAD_SYMBOL'],
    [new (ccxt as any).RateLimitExceeded('429'), 'RATE_LIMITED'],
    [new (ccxt as any).RequestTimeout('slow'), 'TIMEOUT'],
    [new (ccxt as any).ExchangeNotAvailable('down'), 'UPSTREAM_UNAVAILABLE'],
    [new (ccxt as any).OnMaintenance('later'), 'UPSTREAM_UNAVAILABLE'],
    [new (ccxt as any).AuthenticationError('bad key'), 'EXCHANGE_ACCESS_DENIED'],
    [new (ccxt as any).PermissionDenied('Unmatched IP, please check'), 'EXCHANGE_IP_NOT_ALLOWED'],
    [new (ccxt as any).InsufficientFunds('poor'), 'INSUFFICIENT_FUNDS'],
    [new (ccxt as any).OrderNotFound('gone'), 'NOT_FOUND'],
    [new (ccxt as any).InvalidOrder('bad'), 'INVALID_ORDER'],
    [new (ccxt as any).ExchangeError('generic'), 'UPSTREAM_UNAVAILABLE'],
    [named('NotSupported'), 'NOT_SUPPORTED'],
    [new Error('binance does not support watchOHLCV'), 'NOT_SUPPORTED'],
    [named('TimeoutError'), 'TIMEOUT'],
    [new Error('anything else'), 'INTERNAL'],
    ['a string', 'INTERNAL'],
  ] as const)('%s -> %s', (error, code) => {
    expect(toContractError(error).body.code).toBe(code);
  });

  it('never passes the upstream message on', () => {
    const e = toContractError(new (ccxt as any).ExchangeError('binance {"code":-1,"msg":"apiKey=abc"}'));
    expect(e.message).not.toContain('apiKey');
  });

  it('keeps a contract error and adds the provider once', () => {
    const original = ContractError.of('BAD_SYMBOL', 'nope');
    const withProvider = toContractError(original, 'ccxt');
    expect(withProvider.body).toMatchObject({ code: 'BAD_SYMBOL', message: 'nope', provider: 'ccxt' });
    expect(toContractError(withProvider, 'other').body.provider).toBe('ccxt');
    expect(withProvider.status).toBe(400);
  });

  it('health and failover rules', () => {
    expect(countsAgainstHealth('UPSTREAM_UNAVAILABLE')).toBe(true);
    expect(countsAgainstHealth('BAD_SYMBOL')).toBe(false);
    expect(allowsFailover('BAD_SYMBOL')).toBe(true);
    expect(allowsFailover('EXCHANGE_ACCESS_DENIED')).toBe(false);
    expect(allowsFailover('BAD_REQUEST')).toBe(false);
  });
});
