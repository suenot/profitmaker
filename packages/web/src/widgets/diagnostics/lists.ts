import type { ExchangeAccount, Market, ProviderInfo } from '@profitmaker/types/contract';

/**
 * Pure parts of the Exchanges, Markets and Pairs diagnostics (React:
 * ExchangesWidget, MarketsWidget, PairsWidget). The lists come from the
 * server: its providers, the exchanges it serves and their symbols.
 */

/** Market order of the lists. */
const MARKET_ORDER: readonly Market[] = ['spot', 'margin', 'futures'];

const NOTES: Readonly<Record<string, string>> = {
  spot: 'Spot trading',
  futures: 'Futures contracts',
  margin: 'Margin trading',
  options: 'Options contracts',
  inverse: 'Inverse perpetual contracts',
  swap: 'Perpetual swap contracts',
  advanced: 'Advanced trading features',
};

/** The line under a market name, as in the React Markets diagnostic. */
export const marketNote = (market: string): string => NOTES[market] ?? 'Market type';

/** The line under a pair: BTC to USDT. */
export function pairNote(pair: string): string {
  const [base = '', quote = ''] = pair.split('/');
  return base && quote ? `${base} to ${quote}` : 'Trading pair';
}

/** The exchanges a provider serves: the server's list for a provider of any exchange, else its own, sorted. */
export function providerExchanges(p: ProviderInfo, server: readonly string[]): string[] {
  return p.capabilities.exchanges === '*' ? [...server] : [...p.capabilities.exchanges].sort();
}

/** Markets of an exchange: those of every provider serving it, in the order spot, margin, futures. */
export function exchangeMarkets(providers: readonly ProviderInfo[], exchange: string): Market[] {
  const found = new Set<Market>();
  for (const p of providers) {
    const ex = p.capabilities.exchanges;
    if (ex === '*' || ex.includes(exchange)) for (const m of p.capabilities.markets) found.add(m);
  }
  return MARKET_ORDER.filter((m) => found.has(m));
}

/** The exchanges of the user's accounts, each once, sorted. */
export const accountExchanges = (accounts: readonly ExchangeAccount[]): string[] => [...new Set(accounts.map((a) => a.exchange))].sort();

/** Pairs whose name holds the query (any case); all of them for an empty query. */
export function filterPairs(pairs: readonly string[], query: string): readonly string[] {
  const q = query.trim().toLowerCase();
  return q ? pairs.filter((p) => p.toLowerCase().includes(q)) : pairs;
}

/** The message of a failed request. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : 'Unknown error');
