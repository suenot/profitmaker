import { z } from 'zod';

export const marketSchema = z
  .enum(['spot', 'margin', 'futures'])
  .meta({
    id: 'Market',
    description: 'Market of an instrument. futures covers perpetual swaps and dated futures.',
  });
export type Market = z.infer<typeof marketSchema>;

export const TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M'] as const;
export const timeframeSchema = z
  .enum(TIMEFRAMES)
  .meta({ id: 'Timeframe', description: 'Candle length: m minutes, h hours, d day, w week, M month.' });
export type Timeframe = z.infer<typeof timeframeSchema>;

const MINUTE_US = 60_000_000;
const TIMEFRAME_MINUTES: Record<Timeframe, number> = {
  '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '6h': 360, '12h': 720, '1d': 1440, '1w': 10_080, '1M': 43_200,
};

/** Length of one candle in µs; a month counts as 30 days (a page boundary, not a calendar). */
export function timeframeUs(tf: Timeframe): number {
  return TIMEFRAME_MINUTES[tf] * MINUTE_US;
}

/** Bar lengths of a footprint: from the tape, so shorter than candles go. */
export const FOOTPRINT_TIMEFRAMES = ['5s', '15s', '30s', '1m', '5m'] as const;
export const footprintTimeframeSchema = z
  .enum(FOOTPRINT_TIMEFRAMES)
  .meta({ id: 'FootprintTimeframe', description: 'Length of a footprint bar: s seconds, m minutes.' });
export type FootprintTimeframe = z.infer<typeof footprintTimeframeSchema>;

const FOOTPRINT_SECONDS: Record<FootprintTimeframe, number> = { '5s': 5, '15s': 15, '30s': 30, '1m': 60, '5m': 300 };

/** Length of one footprint bar in µs. */
export function footprintTimeframeUs(tf: FootprintTimeframe): number {
  return FOOTPRINT_SECONDS[tf] * 1_000_000;
}

/** Public market data a provider can serve and the stream can carry. */
export const MARKET_DATA_TYPES = ['ticker', 'orderbook', 'trades', 'candles', 'futures_stats'] as const;
export const marketDataTypeSchema = z.enum(MARKET_DATA_TYPES).meta({ id: 'MarketDataType' });
export type MarketDataType = z.infer<typeof marketDataTypeSchema>;

/** Private data of one exchange account. */
export const ACCOUNT_DATA_TYPES = ['balances', 'orders', 'positions', 'my_trades', 'ledger', 'leverage', 'transfers'] as const;
export const accountDataTypeSchema = z.enum(ACCOUNT_DATA_TYPES).meta({ id: 'AccountDataType' });
export type AccountDataType = z.infer<typeof accountDataTypeSchema>;

export const dataTypeSchema = z
  .enum([...MARKET_DATA_TYPES, ...ACCOUNT_DATA_TYPES])
  .meta({ id: 'DataType', description: 'Any data type of the contract: market data or account data.' });
export type DataType = z.infer<typeof dataTypeSchema>;

export const exchangeIdSchema = z.string().min(1).max(64).describe('Exchange id as ccxt names it, e.g. binance, bybit.');
export const symbolSchema = z
  .string()
  .min(1)
  .max(128)
  .describe('Unified symbol: BASE/QUOTE for spot, BASE/QUOTE:SETTLE for swaps, with -YYMMDD for dated futures.');

/** One tradable instrument: where it trades and what it is called there. */
export const instrumentSchema = z
  .object({
    exchange: exchangeIdSchema,
    market: marketSchema,
    symbol: symbolSchema,
  })
  .meta({ id: 'Instrument' });
export type Instrument = z.infer<typeof instrumentSchema>;

export const sideSchema = z.enum(['buy', 'sell']).meta({ id: 'Side' });
export type Side = z.infer<typeof sideSchema>;

export const MARGIN_MODES = ['cross', 'isolated'] as const;
export const marginModeSchema = z
  .enum(MARGIN_MODES)
  .meta({ id: 'MarginMode', description: 'Margin mode of an order or account read: cross or isolated (1.34.0).' });
export type MarginMode = z.infer<typeof marginModeSchema>;

export const MARGIN_LOANS = ['none', 'borrow', 'repay'] as const;
export const marginLoanSchema = z.enum(MARGIN_LOANS).meta({
  id: 'MarginLoan',
  description:
    'Whether a margin order borrows or repays: none spends only free funds, borrow lends what is missing, repay pays back debt with what the order brings (1.34.0).',
});
export type MarginLoan = z.infer<typeof marginLoanSchema>;
