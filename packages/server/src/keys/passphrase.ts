import ccxt from 'ccxt';

/** Whether an exchange signs requests with a passphrase besides the key and its secret (OKX, KuCoin, Bitget). */
export function needsPassphrase(exchange: string): boolean {
  const Exchange = (ccxt as unknown as Record<string, unknown>)[exchange];
  if (typeof Exchange !== 'function' || !ccxt.exchanges.includes(exchange)) return false;
  return new (Exchange as new () => { requiredCredentials?: { password?: boolean } })().requiredCredentials?.password === true;
}
