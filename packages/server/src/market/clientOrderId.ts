import { createHash, randomUUID } from 'node:crypto';
import type { Market } from '@profitmaker/types/contract';

/**
 * The client order id in the form each exchange takes (#356).
 *
 * An order that got no answer is found again by this id, so it has to reach
 * the exchange and come back with the order. Exchanges differ: Gate takes 28
 * characters, Hyperliquid a 0x hex number, Bitfinex an integer. An id that
 * fits goes as it is. One that does not is replaced by a digest of it: never
 * by a slice, because two long ids may start with the same characters.
 */
interface IdForm {
  fits: RegExp;
  make: (digest: string) => string;
  /** Where ccxt reads the id from when it drops `clientOrderId`. */
  param?: string;
}

/** 32 hex characters in the shape of a UUID v4 without dashes: Kraken reads such an id as a UUID. */
const hex32 = (digest: string) => `${digest.slice(0, 12)}4${digest.slice(13, 16)}8${digest.slice(17, 32)}`;
const text = (fits: RegExp, param?: string): IdForm => ({ fits, make: hex32, ...(param ? { param } : {}) });

const BINANCE = text(/^[.A-Z:/a-z0-9_-]{1,36}$/);
const BYBIT = text(/^[\w-]{1,36}$/);
const OKX = text(/^[0-9A-Za-z]{1,32}$/);
const UP_TO_40 = text(/^[\w-]{1,40}$/);
/** ccxt adds the prefix t- itself. It takes an id that starts with t- as already prefixed, and up to 4.5.98 it sent no id when it started with a t. */
const GATE: IdForm = { fits: /^(?!t)[\w.-]{1,28}$/, make: (digest) => digest.slice(0, 28) };
/** Below 2^31: the smallest integer field among these exchanges is 32 bits wide. */
const INTEGER: IdForm = { fits: /^[1-9]\d{0,8}$/, make: (digest) => String((parseInt(digest.slice(0, 8), 16) % 999_999_999) + 1) };

const FORMS: Record<string, IdForm> = {
  binance: BINANCE,
  binanceus: BINANCE,
  binanceusdm: BINANCE,
  binancecoinm: BINANCE,
  aster: BINANCE,
  bybit: BYBIT,
  bybiteu: BYBIT,
  bybitid: BYBIT,
  okx: OKX,
  okxus: OKX,
  myokx: OKX,
  bitget: UP_TO_40,
  kucoin: UP_TO_40,
  kucoinfutures: UP_TO_40,
  bingx: UP_TO_40,
  phemex: UP_TO_40,
  gate: GATE,
  gateeu: GATE,
  mexc: text(/^[\w-]{1,32}$/),
  htx: text(/^[\w-]{1,64}$/),
  kraken: text(/^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|[\w-]{1,18})$/i),
  krakenfutures: text(/^[\w-]{1,64}$/),
  hyperliquid: { fits: /^0x[0-9a-f]{32}$/i, make: (digest) => `0x${hex32(digest)}` },
  cryptocom: text(/^[\w-]{1,36}$/, 'client_oid'),
  coinbase: text(/^[\w-]{1,64}$/, 'client_order_id'),
  bitfinex: INTEGER,
  backpack: INTEGER,
  dydx: INTEGER,
  lighter: INTEGER,
  ndax: INTEGER,
  woo: INTEGER,
};

/** ccxt sends no client order id there, or does not read it back: an order cannot be found by it. */
const LOST: ReadonlySet<string> = new Set([
  'bit2c', 'bitbank', 'bitbns', 'bitflyer', 'bitopro', 'bitso', 'bitteam', 'bitvavo', 'btcbox', 'coincheck', 'coinone', 'coinspot',
  'deribit', 'digifinex', 'hibachi', 'hollaex', 'independentreserve', 'indodax', 'luno', 'mercado', 'mudrex', 'nado', 'p2b', 'paymium',
  'polymarket', 'zaif',
]);

function formOf(exchange: string, market: Market): IdForm | undefined {
  // Contracts of HTX take an integer, its spot market takes text.
  if (exchange === 'htx' && market !== 'spot') return INTEGER;
  return FORMS[exchange];
}

/** The id as the exchange takes it. An exchange whose form is not known gets the id unchanged. */
export function exchangeOrderId(exchange: string, market: Market, id: string): string {
  const form = formOf(exchange, market);
  if (!form || form.fits.test(id)) return id;
  return form.make(createHash('sha256').update(id).digest('hex'));
}

/** The ccxt parameters that carry the id. */
export function clientOrderIdParams(exchange: string, market: Market, id: string): Record<string, string> {
  const value = exchangeOrderId(exchange, market, id);
  const param = formOf(exchange, market)?.param;
  return { clientOrderId: value, ...(param ? { [param]: value } : {}) };
}

/** Whether an order can be found by its client order id there. */
export const carriesClientOrderId = (exchange: string): boolean => !LOST.has(exchange);

/** An id for an order whose sender gave none; null where the form is not known, so such an order goes without one. */
export const newClientOrderId = (exchange: string): string | null => (FORMS[exchange] ? randomUUID().replace(/-/g, '') : null);

const plain = (id: string) => id.toLowerCase().replace(/^t-/, '').replace(/-/g, '');

/** Whether the exchange shows the id that was sent: Gate returns it with a t- prefix, BingX in lower case. */
export const sameClientOrderId = (sent: string, seen: string | null): boolean => seen !== null && plain(seen) === plain(sent);
