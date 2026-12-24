import { describe, expect, it } from 'vitest';
import ccxt from 'ccxt';
import type { Market } from '@profitmaker/types/contract';
import { carriesClientOrderId, clientOrderIdParams, exchangeOrderId, newClientOrderId, sameClientOrderId } from './clientOrderId';

/** The client order id reaches each exchange in the form it takes (#356). */

const PAGE_ID = '3f9a1c7be2d04586a7b1c2d3e4f50617';

/** The order request ccxt would send, with no network: the exchange never answers it. */
async function requestOf(exchange: string, market: Market, params: Record<string, string>): Promise<string> {
  const Exchange = (ccxt as unknown as Record<string, new (config: object) => any>)[exchange]!;
  const ex = new Exchange({
    apiKey: 'k'.repeat(36),
    secret: Buffer.from('s'.repeat(32)).toString('base64'),
    password: 'p',
    uid: '1',
    accountId: '1',
    walletAddress: `0x${'1'.repeat(40)}`,
    privateKey: `0x${'2'.repeat(64)}`,
    enableRateLimit: false,
  });
  const swap = market === 'futures';
  const symbol = swap ? 'BTC/USDT:USDT' : 'BTC/USDT';
  const contract = swap ? { settle: 'USDT', settleId: 'USDT', linear: true, inverse: false, contractSize: 1 } : {};
  const info = { orderTypes: ['LIMIT', 'MARKET'], timeInForce: ['GTC'], szDecimals: 4, stepSize: '1', account_id: '1' };
  const limits = { amount: { min: 0.0001 }, price: {}, cost: {}, leverage: {} };
  ex.setMarkets(
    [{ id: 'BTCUSDT', lowercaseId: 'btcusdt', symbol, base: 'BTC', quote: 'USDT', baseId: '0', quoteId: 'USDT', type: swap ? 'swap' : 'spot', spot: !swap, margin: false, swap, future: false, option: false, contract: swap, active: true, taker: 0.001, maker: 0.001, precision: { amount: 0.0001, price: 0.01 }, limits, info, ...contract }],
    { BTC: { id: 'BTC', code: 'BTC', precision: 8 }, USDT: { id: 'USDT', code: 'USDT', precision: 6 } },
  );
  let sent = '';
  ex.fetch = async (url: string, method: string, _headers: unknown, body: unknown) => {
    if (method === 'GET') {
      const data = exchange === 'htx' ? [{ id: 1, type: 'spot', state: 'working' }] : { accountMode: 'CLASSIC', selfAccountMode: 'CLASSIC' };
      return { retCode: 0, code: exchange === 'kucoin' ? '200000' : '0', status: 'ok', success: true, result: { unifiedMarginStatus: 5 }, data };
    }
    sent = `${decodeURIComponent(url)} ${typeof body === 'string' ? body : JSON.stringify(body)}`;
    throw new ccxt.RequestTimeout('no answer');
  };
  await ex.createOrder(symbol, 'limit', 'buy', 1, 100, params).catch((error: unknown) => {
    if (!(error instanceof ccxt.RequestTimeout)) throw error;
  });
  return sent;
}

const SPOT = ['binance', 'bybit', 'okx', 'bitget', 'kucoin', 'gate', 'mexc', 'htx', 'bingx', 'kraken', 'cryptocom', 'coinbase', 'bitfinex', 'phemex', 'woo'];
const FUTURES = ['binanceusdm', 'aster', 'bybit', 'okx', 'bitget', 'kucoinfutures', 'gate', 'mexc', 'htx', 'bingx', 'krakenfutures', 'hyperliquid', 'phemex', 'backpack', 'woo'];

describe('the client order id on each exchange', () => {
  it.each([...SPOT.map((id) => [id, 'spot'] as const), ...FUTURES.map((id) => [id, 'futures'] as const)])('is in the order request: %s %s', async (exchange, market) => {
    const sent = await requestOf(exchange, market, clientOrderIdParams(exchange, market, PAGE_ID));
    expect(sent).toContain(exchangeOrderId(exchange, market, PAGE_ID));
  });

  it('would not get past ccxt on Gate as the page makes it', async () => {
    await expect(requestOf('gate', 'spot', { clientOrderId: PAGE_ID })).rejects.toThrow(/28 bytes/);
  });
});

describe('exchangeOrderId', () => {
  it('leaves an id that fits as it is', () => {
    expect(exchangeOrderId('binance', 'spot', 'my-order_1')).toBe('my-order_1');
    expect(exchangeOrderId('okx', 'futures', PAGE_ID)).toBe(PAGE_ID);
    expect(exchangeOrderId('gate', 'spot', 'my-order')).toBe('my-order');
    expect(exchangeOrderId('bitfinex', 'spot', '12345')).toBe('12345');
    expect(exchangeOrderId('someexchange', 'spot', 'as is, whatever it is')).toBe('as is, whatever it is');
  });

  it('makes one of the right form from an id that does not, the same one each time', () => {
    const forms: [string, Market, RegExp][] = [
      ['okx', 'spot', /^[0-9a-f]{32}$/],
      ['gate', 'spot', /^[0-9a-f]{28}$/],
      ['hyperliquid', 'futures', /^0x[0-9a-f]{32}$/],
      ['kraken', 'spot', /^[0-9a-f]{12}4[0-9a-f]{3}8[0-9a-f]{15}$/],
      ['bitfinex', 'spot', /^[1-9]\d{0,8}$/],
      ['htx', 'futures', /^[1-9]\d{0,8}$/],
    ];
    for (const [exchange, market, form] of forms) {
      const made = exchangeOrderId(exchange, market, 'an-id-that-is-too-long-for-this-exchange-1');
      expect(made, exchange).toMatch(form);
      expect(exchangeOrderId(exchange, market, 'an-id-that-is-too-long-for-this-exchange-1')).toBe(made);
      // The same first characters are another order.
      expect(exchangeOrderId(exchange, market, 'an-id-that-is-too-long-for-this-exchange-2')).not.toBe(made);
      // What was made fits, so making it again changes nothing.
      expect(exchangeOrderId(exchange, market, made)).toBe(made);
    }
  });

  it('never gives Gate an id that starts with a t: ccxt may read it as its own prefix', () => {
    expect(exchangeOrderId('gate', 'spot', 'take-1')).toMatch(/^[0-9a-f]{28}$/);
  });
});

describe('finding an order by its id', () => {
  it('knows the id in the way the exchange writes it back', () => {
    expect(sameClientOrderId('3f9a', 't-3f9a')).toBe(true);
    expect(sameClientOrderId('My-Order', 'my-order')).toBe(true);
    expect(sameClientOrderId(PAGE_ID, '3f9a1c7b-e2d0-4586-a7b1-c2d3e4f50617')).toBe(true);
    expect(sameClientOrderId('3f9a', '3f9b')).toBe(false);
    expect(sameClientOrderId('3f9a', null)).toBe(false);
  });

  it('makes an id only where the form is known, and knows where none is kept', () => {
    expect(newClientOrderId('binance')).toMatch(/^[0-9a-f]{32}$/);
    expect(newClientOrderId('binance')).not.toBe(newClientOrderId('binance'));
    expect(newClientOrderId('someexchange')).toBeNull();
    expect(newClientOrderId('deribit')).toBeNull();
    expect(carriesClientOrderId('binance')).toBe(true);
    expect(carriesClientOrderId('deribit')).toBe(false);
  });
});
