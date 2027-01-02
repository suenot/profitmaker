import { ContractError } from '../market/errors';

/**
 * The trading sandbox (sandbox.marketmaker.cc) answers as Binance, Bybit and
 * OKX do, with virtual money. Its API key is a marketmaker.cc key, which no
 * exchange issues, so the key alone says where an account belongs.
 */
const SANDBOX_URL = 'https://sandbox-api.marketmaker.cc';
const KEY_PREFIX = 'mk_live_';
const EMULATED = new Set(['binance', 'binanceusdm', 'bybit', 'okx']);

export const isSandboxKey = (apiKey: string | undefined): boolean => apiKey?.startsWith(KEY_PREFIX) ?? false;

/** A sandbox key is never sent to an exchange the sandbox does not stand for. */
export function requireEmulated(exchangeId: string): void {
  if (!EMULATED.has(exchangeId)) {
    throw ContractError.of('NOT_SUPPORTED', `the sandbox has no ${exchangeId}: a sandbox key works with binance, bybit and okx`);
  }
}

/** Points every REST and WebSocket address of a ccxt instance at the sandbox. */
export async function toSandbox(exchange: any, host: string = SANDBOX_URL): Promise<void> {
  const socket = host.replace(/^http/, 'ws');
  const rehost = (urls: any): any => {
    if (typeof urls === 'string') return urls.replace(/^(https?|wss?):\/\/[^/]+/, (_, scheme: string) => (scheme.startsWith('ws') ? socket : host));
    if (!urls || typeof urls !== 'object') return urls;
    return Object.fromEntries(Object.entries(urls).map(([key, value]) => [key, rehost(value)]));
  };
  exchange.urls.api = rehost(exchange.urls.api);
  // ccxt tells Binance spot streams from futures ones by `/stream` in the address.
  if (exchange.id.startsWith('binance') && exchange.urls.api.ws) exchange.urls.api.ws.spot = `${socket}/stream/ws`;
  // ccxt picks the error tables of Binance by the host of the request, so hand it
  // the host the path belongs to: -4164 of futures stays an invalid order.
  if (exchange.id.startsWith('binance')) {
    const tables = exchange.getExceptionsByUrl.bind(exchange);
    const home = (url: string) =>
      url.replace(`${host}/fapi/`, 'https://fapi.binance.com/fapi/').replace(`${host}/dapi/`, 'https://dapi.binance.com/dapi/').replace(`${host}/api/`, 'https://api.binance.com/api/');
    exchange.getExceptionsByUrl = (url: string, kind: string) => tables(home(url), kind);
  }
  // ccxt needs this for a plain ws:// sandbox, as in local runs.
  if (host.startsWith('http://')) await exchange.loadHttpProxyAgent?.();
}
