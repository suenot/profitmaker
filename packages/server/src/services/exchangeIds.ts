/** Legacy CCXT ids removed in 4.5.74 but still present in saved accounts/groups. */
const CCXT_EXCHANGE_ALIASES = new Map<string, string>([
  ['coinbaseadvanced', 'coinbase'],
  ['gateio', 'gate'],
  ['huobi', 'htx'],
]);

/** Ids that name only the futures of an exchange. */
const FUTURES_OF = new Map<string, string>([
  ['binancecoinm', 'binance'],
  ['binanceusdm', 'binance'],
  ['krakenfutures', 'kraken'],
  ['kucoinfutures', 'kucoin'],
]);

export const canonicalExchangeId = (exchangeId: string): string => CCXT_EXCHANGE_ALIASES.get(exchangeId) ?? exchangeId;

/** The exchange an id names, whatever the spelling and the market. */
export const venueOf = (exchangeId: string): string => {
  const id = canonicalExchangeId(exchangeId.trim().toLowerCase());
  return FUTURES_OF.get(id) ?? id;
};

/** Whether two ids name one exchange, whatever the spelling and the market. */
export const sameExchange = (a: string, b: string): boolean => venueOf(a) === venueOf(b);
