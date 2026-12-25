import { describe, expect, it } from 'vitest';
import ccxt from 'ccxt';
import { fromServerFactory } from './adapter';
import { checkOrderLeverage, orderCarriesLeverage } from './leverage';

/** The leverage inside an order: which contracts take one, and that it reaches the exchange (#428). */

/** The body of the order request ccxt would send, with no network: the exchange never answers it. */
async function requestOf(exchange: string, symbol: string, over: { leverage?: number; reduce_only?: boolean } = {}): Promise<Record<string, unknown>> {
  const Exchange = (ccxt as unknown as Record<string, new (config: object) => any>)[exchange]!;
  const ex = new Exchange({ apiKey: 'k'.repeat(36), secret: 's'.repeat(32), password: 'p', uid: '1', enableRateLimit: false });
  const [, base, quote, settle] = /^(.+)\/(.+):(.+)$/.exec(symbol)!;
  const linear = settle === quote;
  ex.setMarkets(
    [{ id: 'CONTRACT', lowercaseId: 'contract', symbol, base, quote, baseId: base, quoteId: quote, type: 'swap', spot: false, margin: false, swap: true, future: false, option: false, contract: true, active: true, taker: 0.001, maker: 0.001, precision: { amount: 1, price: 0.1 }, limits: { amount: {}, price: {}, cost: {}, leverage: {} }, info: {}, settle, settleId: settle, linear, inverse: !linear, contractSize: 1 }],
    Object.fromEntries([base, quote].map((code) => [code, { id: code, code, precision: 8 }])),
  );
  let sent: Record<string, unknown> | undefined;
  ex.fetch = async (_url: string, method: string, _headers: unknown, body: unknown) => {
    if (method === 'GET') return { code: '200000', status: 'ok', data: {} };
    sent = typeof body === 'string' ? JSON.parse(body) : (body as Record<string, unknown>);
    throw new ccxt.RequestTimeout('no answer');
  };
  const factory = { id: 'ccxt', supportedExchanges: '*', capabilities: { trading: true }, create: async () => ({ trading: ex }) };
  const provider = fromServerFactory(factory as never, { kind: 'builtin', allExchanges: () => [exchange] });
  const order = { symbol, side: 'buy', type: 'limit', amount: 1, price: 100, ...over } as const;
  await provider.account!.placeOrder!({ exchange, market: 'futures', accountId: 'a', config: { exchangeId: exchange } as never, order }).catch(() => undefined);
  if (!sent) throw new Error('no order was sent');
  return sent;
}

describe('the leverage in the order request', () => {
  it.each([
    ['kucoinfutures', 'BTC/USDT:USDT', 'leverage'],
    ['kucoinfutures', 'BTC/USD:BTC', 'leverage'],
    ['bitfinex', 'BTC/USDT:USDT', 'lev'],
    ['htx', 'BTC/USD:BTC', 'lever_rate'],
  ])('%s %s carries it as %s', async (exchange, symbol, field) => {
    expect(orderCarriesLeverage(exchange, symbol)).toBe(true);
    expect(Number((await requestOf(exchange, symbol, { leverage: 7 }))[field])).toBe(7);
  });

  it('is left to the exchange when the order has none', async () => {
    expect(await requestOf('bitfinex', 'BTC/USDT:USDT')).not.toHaveProperty('lev');
  });
});

describe('a coin-margined order on HTX', () => {
  it('says whether it opens a position or closes one', async () => {
    expect(await requestOf('htx', 'BTC/USD:BTC')).toMatchObject({ offset: 'open', direction: 'buy' });
    expect(await requestOf('htx', 'BTC/USD:BTC', { reduce_only: true })).toMatchObject({ offset: 'close' });
    expect(await requestOf('htx', 'BTC/USDT:USDT')).not.toHaveProperty('offset');
  });
});

describe('which contracts take a leverage with an order', () => {
  it('knows the exchange by any of its ids', () => {
    for (const id of ['kucoin', 'kucoinfutures']) expect(orderCarriesLeverage(id, 'BTC/USDT:USDT')).toBe(true);
    for (const id of ['htx', 'huobi']) expect(orderCarriesLeverage(id, 'BTC/USD:BTC')).toBe(true);
  });

  it.each([
    ['binance', 'BTC/USDT:USDT'],
    ['bybit', 'BTC/USD:BTC'],
    ['htx', 'BTC/USDT:USDT'],
    ['kucoin', 'BTC/USDT'],
    ['bitfinex', 'BTC/USD'],
  ])('refuses one for %s %s', (exchange, symbol) => {
    expect(orderCarriesLeverage(exchange, symbol)).toBe(false);
    expect(() => checkOrderLeverage({ exchange, symbol })).not.toThrow();
    expect(() => checkOrderLeverage({ exchange, symbol, leverage: 5 })).toThrow(/account\.setLeverage/);
  });

  it('reads dated contracts too', () => {
    expect(orderCarriesLeverage('kucoin', 'BTC/USD:BTC-261225')).toBe(true);
    expect(orderCarriesLeverage('htx', 'BTC/USDT:USDT-261225')).toBe(false);
  });
});
