/**
 * Snapshot of one derivatives market (#50): prices, funding and open interest,
 * as the Futures Stats widget shows them. All times are integer microseconds.
 */

/** Parts of the snapshot that come from separate exchange calls. */
export type FuturesStatsSection = 'ticker' | 'fundingRate' | 'openInterest';

export interface FuturesStats {
  /** The contract the numbers belong to, e.g. `BTC/USDT:USDT`. */
  symbol: string;
  /** The pair that was asked for; a spot pair resolves to its perpetual. */
  requestedSymbol: string;
  /** Perpetual swap or dated future. */
  kind: 'swap' | 'future';
  base?: string;
  quote?: string;
  /** Currency the contract settles in. */
  settle?: string;
  /** Linear (settled in the quote) or inverse (settled in the base). */
  linear?: boolean;
  /** Base units per contract. */
  contractSize?: number;
  /** Expiry of a dated future, µs. */
  expiryUs?: number;

  lastPrice?: number;
  /** Price the exchange uses for P&L and liquidations. */
  markPrice?: number;
  /** Spot price index the contract tracks. */
  indexPrice?: number;
  change24hPercent?: number;
  /** 24h volume in the quote currency. */
  volume24hQuote?: number;

  /** Rate of the coming settlement, a fraction (0.0001 = 0.01%). */
  fundingRate?: number;
  /** Rate the exchange predicts for the settlement after it, when it publishes one. */
  predictedFundingRate?: number;
  fundingIntervalHours?: number;
  /** When the coming funding settles, µs. */
  nextFundingUs?: number;

  /** Open contracts. */
  openInterest?: number;
  /** Open interest in the quote currency. */
  openInterestValue?: number;

  /** When the server read the exchange, µs. */
  asOfUs: number;
  /** Sections the exchange does not offer through ccxt. */
  unsupported: FuturesStatsSection[];
  /** Sections the exchange offers but failed to return this time. */
  failed: FuturesStatsSection[];
}
