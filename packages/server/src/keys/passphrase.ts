import ccxt from 'ccxt';

/** Exchanges whose orders and transfers take the name of a sub-account (CEX.IO). */
const WITH_SUB_ACCOUNT = new Set(['cex']);

/** Whether an exchange signs requests with a passphrase besides the key and its secret (OKX, KuCoin, Bitget). */
export function needsPassphrase(exchange: string): boolean {
  const Exchange = (ccxt as unknown as Record<string, unknown>)[exchange];
  if (typeof Exchange !== 'function' || !ccxt.exchanges.includes(exchange)) return false;
  return new (Exchange as new () => { requiredCredentials?: { password?: boolean } })().requiredCredentials?.password === true;
}

/** Whether orders and transfers on this exchange need the name of a sub-account. */
export function needsSubAccount(exchange: string): boolean {
  return WITH_SUB_ACCOUNT.has(exchange.trim().toLowerCase());
}
