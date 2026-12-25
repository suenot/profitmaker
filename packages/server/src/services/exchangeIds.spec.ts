import { describe, expect, it } from 'vitest';
import { sameExchange } from './exchangeIds';

describe('sameExchange', () => {
  it.each([
    ['binance', 'binance'],
    ['Binance ', 'binance'],
    ['gateio', 'gate'],
    ['huobi', 'htx'],
    ['coinbaseadvanced', 'coinbase'],
    ['binance', 'binanceusdm'],
    ['binancecoinm', 'binanceusdm'],
    ['krakenfutures', 'kraken'],
    ['kucoin', 'kucoinfutures'],
  ])('%s and %s are one exchange', (a, b) => {
    expect(sameExchange(a, b)).toBe(true);
    expect(sameExchange(b, a)).toBe(true);
  });

  it.each([
    ['binance', 'bybit'],
    ['binance', 'binanceus'],
    ['okx', 'okxus'],
    ['gate', 'gemini'],
  ])('%s and %s are two', (a, b) => {
    expect(sameExchange(a, b)).toBe(false);
  });
});
