import ccxt from 'ccxt';
import { canonicalExchangeId } from '../services/exchangeIds';

/** Exchanges whose orders and transfers take the name of a sub-account (CEX.IO). */
const WITH_SUB_ACCOUNT = new Set(['cex']);

/** Credential fields exchange accounts carry and forward to ccxt today. */
const SUPPORTED_CREDENTIALS = new Set(['apiKey', 'secret', 'password']);

function requiredCredentialsOf(exchange: string): Record<string, boolean | undefined> | null {
  const id = canonicalExchangeId(exchange.trim().toLowerCase());
  if (!ccxt.exchanges.includes(id)) return null;
  const Exchange = (ccxt as unknown as Record<string, unknown>)[id];
  if (typeof Exchange !== 'function') return null;
  return new (Exchange as new () => { requiredCredentials?: Record<string, boolean | undefined> })().requiredCredentials ?? null;
}

/** Whether an exchange signs requests with a passphrase besides the key and its secret (OKX, KuCoin, Bitget). */
export function needsPassphrase(exchange: string): boolean {
  return requiredCredentialsOf(exchange)?.password === true;
}

/**
 * Required ccxt credentials this app has no field for (for example walletAddress,
 * privateKey, accountId, uid or login). Empty for supported exchanges and non-ccxt ids.
 */
export function unsupportedCredentials(exchange: string): string[] {
  const required = requiredCredentialsOf(exchange);
  if (!required) return [];
  return Object.entries(required)
    .filter(([name, needed]) => needed === true && !SUPPORTED_CREDENTIALS.has(name))
    .map(([name]) => name)
    .sort();
}

/** Whether orders and transfers on this exchange need the name of a sub-account. */
export function needsSubAccount(exchange: string): boolean {
  return WITH_SUB_ACCOUNT.has(exchange.trim().toLowerCase());
}
