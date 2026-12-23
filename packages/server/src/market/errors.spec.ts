import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ccxt from 'ccxt';
import { ContractError, allowsFailover, countsAgainstHealth, exchangeReason, sentOnceError, toContractError } from './errors';
import { DemoExchangeError } from '@profitmaker/demo-exchange';
import { __resetEgressIpForTests, getEgressIp } from '../services/egressIp';

const named = (name: string, message = 'boom') => Object.assign(new Error(message), { name });
/** What Bun throws when the network cuts a fetch. */
const cut = (code: string) => Object.assign(new TypeError(`${code}: The socket connection was closed`), { code });

// A refused address looks the server's address up again: no test may reach the network for it.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('no network in tests'))));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  await getEgressIp();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __resetEgressIpForTests();
});

describe('sentOnceError', () => {
  it.each([
    [new ccxt.RequestTimeout('slow'), 'TIMEOUT'],
    [new ccxt.NetworkError('socket hang up'), 'UPSTREAM_UNAVAILABLE'],
    [new ccxt.ExchangeNotAvailable('502'), 'UPSTREAM_UNAVAILABLE'],
    [new ccxt.BadResponse('not JSON'), 'UPSTREAM_UNAVAILABLE'],
    [new ccxt.OperationFailed('unclear'), 'UPSTREAM_UNAVAILABLE'],
    [cut('ECONNRESET'), 'UPSTREAM_UNAVAILABLE'],
    [new Error('anything else'), 'INTERNAL'],
  ] as const)('%s may have been carried out', (error, code) => {
    expect(sentOnceError(error, 'orders.place').body).toMatchObject({ code, retryable: false, outcome: 'unknown', message: expect.stringContaining('The order may still have been placed') });
  });

  it.each([
    [new ccxt.ExchangeError('generic'), 'UPSTREAM_UNAVAILABLE', false],
    [new ccxt.OnMaintenance('later'), 'UPSTREAM_UNAVAILABLE', false],
    [new ccxt.InvalidNonce('clock'), 'UPSTREAM_UNAVAILABLE', false],
    [new ccxt.InsufficientFunds('poor'), 'INSUFFICIENT_FUNDS', false],
    [new ccxt.RateLimitExceeded('429'), 'RATE_LIMITED', true],
    [ContractError.of('NO_PROVIDER', 'none'), 'NO_PROVIDER', true],
  ] as const)('%s was refused', (error, code, retryable) => {
    const { body } = sentOnceError(error, 'orders.place');
    expect(body).toMatchObject({ code, retryable });
    expect(body.outcome).toBeUndefined();
  });
});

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
    [cut('ECONNRESET'), 'UPSTREAM_UNAVAILABLE'],
    [cut('FailedToOpenSocket'), 'UPSTREAM_UNAVAILABLE'],
    [cut('ETIMEDOUT'), 'TIMEOUT'],
    [new TypeError('fetch failed', { cause: cut('UND_ERR_CONNECT_TIMEOUT') }), 'TIMEOUT'],
    [new TypeError('fetch failed', { cause: cut('ENOTFOUND') }), 'UPSTREAM_UNAVAILABLE'],
    // A database that is down is our failure, not the exchange's.
    [new Error('Failed query: select 1', { cause: cut('ECONNREFUSED') }), 'INTERNAL'],
    [new TypeError('x is not a function'), 'INTERNAL'],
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

  describe('a refused address', () => {
    const refused = () => toContractError(new (ccxt as any).PermissionDenied('Unmatched IP, please check')).message;

    it('names every address the server went out from', async () => {
      vi.useFakeTimers({ now: 0 });
      let ip = '203.0.113.7';
      expect(refused()).toBe("The exchange rejected the API key IP address. Check the key's IP whitelist.");
      await getEgressIp();
      vi.stubGlobal('fetch', vi.fn(async () => new Response(ip)));
      vi.setSystemTime(60_000);
      await getEgressIp();
      expect(refused()).toContain("Add the server egress IP 203.0.113.7 to the key's IP whitelist.");
      ip = '203.0.113.9';
      vi.setSystemTime(7 * 60_000);
      await getEgressIp();
      expect(refused()).toContain('several addresses: 203.0.113.9, 203.0.113.7 in the last 24 hours. Add all of them');
    });
  });

  it('health and failover rules', () => {
    expect(countsAgainstHealth('UPSTREAM_UNAVAILABLE')).toBe(true);
    expect(countsAgainstHealth('BAD_SYMBOL')).toBe(false);
    expect(allowsFailover('BAD_SYMBOL')).toBe(true);
    expect(allowsFailover('EXCHANGE_ACCESS_DENIED')).toBe(false);
    expect(allowsFailover('BAD_REQUEST')).toBe(false);
  });
});

describe('exchangeReason', () => {
  it("shows the exchange's reason for a refused order, never a long token", () => {
    const bybit = new (ccxt as any).BadRequest('bybit {"retCode":170131,"retMsg":"Insufficient balance.","result":{},"time":1766291000000}');
    expect(toContractError(bybit).body.message).toBe('The request is invalid: Insufficient balance.');
    const binance = new (ccxt as any).InvalidOrder('binance {"code":-1013,"msg":"Filter failure: LOT_SIZE"}');
    expect(toContractError(binance).body.message).toBe('The exchange rejected the order: Filter failure: LOT_SIZE.');
    const okx = new (ccxt as any).BadRequest('okx {"code":"1","msg":"All operations failed","data":[{"sCode":"51000","sMsg":"Parameter posSide error"}]}');
    expect(exchangeReason(okx)).toBe('Parameter posSide error');
    const leaky = new (ccxt as any).BadRequest('x {"msg":"bad signature AbCdEf0123456789AbCdEf0123456789 for key"}');
    expect(exchangeReason(leaky)).toBe('bad signature … for key');
  });

  it("shows the demo venue's own message, and nothing for other codes or plain text", () => {
    expect(toContractError(new DemoExchangeError('BadRequest', 'reduce-only orders are for contracts only')).body.message).toBe('The request is invalid: reduce-only orders are for contracts only.');
    expect(toContractError(new (ccxt as any).BadRequest('no json here')).body.message).toBe('The request is invalid.');
    expect(toContractError(new (ccxt as any).ExchangeError('bybit {"retMsg":"system busy"}')).body.message).toBe('The exchange is temporarily unavailable.');
  });
});
