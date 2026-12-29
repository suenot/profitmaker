import { z } from 'zod';
import {
  instrumentSchema,
  marginLoanSchema,
  marginModeSchema,
  sideSchema,
  timeframeSchema,
  footprintTimeframeSchema,
  exchangeIdSchema,
  marketSchema,
  symbolSchema,
} from './common';
import { tsPrecisionSchema, tsUsSchema } from './time';

const price = z.number().describe('Price in the quote currency.');
const amount = z.number().nonnegative().describe('Amount in the base currency, or contracts for a derivative.');
const optionalNumber = z.number().nullable().optional();

export const tickerSchema = instrumentSchema
  .extend({
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
    bid: price.nullable().describe('Best bid, null when the book side is empty or unknown.'),
    ask: price.nullable().describe('Best ask, null when the book side is empty or unknown.'),
    last: price.nullable().describe('Price of the last trade.'),
    bid_size: optionalNumber,
    ask_size: optionalNumber,
    open_24h: optionalNumber,
    high_24h: optionalNumber,
    low_24h: optionalNumber,
    volume_24h_base: optionalNumber,
    volume_24h_quote: optionalNumber,
    change_24h_pct: optionalNumber.describe('Change over 24 hours in percent (1.5 = +1.5%).'),
  })
  .meta({ id: 'Ticker', description: 'Best prices and 24-hour statistics of one instrument.' });
export type Ticker = z.infer<typeof tickerSchema>;

export const bookLevelSchema = z
  .tuple([price, amount])
  .meta({ id: 'BookLevel', description: '[price, amount]. In an order book delta, amount 0 removes the level.' });
export type BookLevel = z.infer<typeof bookLevelSchema>;

export const orderBookSchema = instrumentSchema
  .extend({
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
    bids: z.array(bookLevelSchema).describe('Bids, best (highest price) first.'),
    asks: z.array(bookLevelSchema).describe('Asks, best (lowest price) first.'),
  })
  .meta({ id: 'OrderBook', description: 'Full order book of one instrument down to the depth that was asked for.' });
export type OrderBook = z.infer<typeof orderBookSchema>;

/**
 * Changes to a streamed order book. Each delta carries the next `seq`; a
 * client that sees a gap asks for a resync and gets a fresh snapshot.
 */
export const orderBookDeltaSchema = instrumentSchema
  .extend({
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
    seq: z.number().int().nonnegative(),
    bids: z.array(bookLevelSchema).describe('Changed bid levels; amount 0 removes the level.'),
    asks: z.array(bookLevelSchema).describe('Changed ask levels; amount 0 removes the level.'),
  })
  .meta({
    id: 'OrderBookDelta',
    description: 'Changed levels of a streamed order book. seq is the previous seq + 1; a gap means resync.',
  });
export type OrderBookDelta = z.infer<typeof orderBookDeltaSchema>;

export const tradeSchema = z
  .object({
    id: z.string().min(1).describe('Trade id from the exchange, or one the server built when the exchange gave none.'),
    ts_us: tsUsSchema,
    price,
    amount,
    side: sideSchema.describe('Side of the taker.'),
  })
  .meta({ id: 'Trade', description: 'One public trade.' });
export type Trade = z.infer<typeof tradeSchema>;

export const tradesSchema = instrumentSchema
  .extend({
    ts_precision: tsPrecisionSchema,
    trades: z.array(tradeSchema).describe('Trades, oldest first.'),
  })
  .meta({ id: 'Trades', description: 'Public trades of one instrument.' });
export type Trades = z.infer<typeof tradesSchema>;

export const candleSchema = z
  .object({
    ts_us: tsUsSchema.describe('Open time of the candle.'),
    open: price,
    high: price,
    low: price,
    close: price,
    volume: z.number().nonnegative().describe('Volume in the base currency.'),
  })
  .meta({ id: 'Candle' });
export type Candle = z.infer<typeof candleSchema>;

export const candlesSchema = instrumentSchema
  .extend({
    timeframe: timeframeSchema,
    ts_precision: tsPrecisionSchema,
    candles: z.array(candleSchema).describe('Candles, oldest first. The last one may still be open.'),
  })
  .meta({ id: 'Candles', description: 'OHLCV candles of one instrument.' });
export type Candles = z.infer<typeof candlesSchema>;

/** Most bars one footprint answer carries. */
export const FOOTPRINT_MAX_BARS = 60;

export const footprintLevelSchema = z
  .tuple([price, amount, amount])
  .meta({ id: 'FootprintLevel', description: '[price, bid, ask]: a price level, the amount sold into the bid there and the amount bought from the ask.' });
export type FootprintLevel = z.infer<typeof footprintLevelSchema>;

export const footprintBarSchema = z
  .object({
    ts_us: tsUsSchema.describe('Start of the bar.'),
    open: price,
    high: price,
    low: price,
    close: price,
    trades: z.number().int().nonnegative().describe('Trades in the bar.'),
    levels: z.array(footprintLevelSchema).describe('Levels that traded, in no order. An update of the stream carries only the changed ones.'),
  })
  .meta({ id: 'FootprintBar' });
export type FootprintBar = z.infer<typeof footprintBarSchema>;

export const footprintSchema = instrumentSchema
  .extend({
    timeframe: footprintTimeframeSchema,
    ts_precision: tsPrecisionSchema,
    price_step: z.number().positive().nullable().describe('Distance between the finest levels; null before the first trade.'),
    since_us: tsUsSchema.nullable().describe('The server has collected the trades from this time on; null before the first one.'),
    bars: z.array(footprintBarSchema).describe('Bars, oldest first. The last one may still be open; one without trades is missing.'),
  })
  .meta({ id: 'Footprint', description: 'Bid and ask volume per price level and bar, added up by the server from the public trades.' });
export type Footprint = z.infer<typeof footprintSchema>;

export const futuresStatsSectionSchema = z.enum(['ticker', 'funding_rate', 'open_interest']).meta({ id: 'FuturesStatsSection' });
export type FuturesStatsSection = z.infer<typeof futuresStatsSectionSchema>;

export const futuresStatsSchema = z
  .object({
    exchange: exchangeIdSchema,
    market: marketSchema,
    symbol: symbolSchema.describe('The contract the numbers belong to, e.g. BTC/USDT:USDT.'),
    requested_symbol: symbolSchema.describe('The pair that was asked for; a spot pair resolves to its perpetual.'),
    kind: z.enum(['swap', 'future']),
    base: z.string().optional(),
    quote: z.string().optional(),
    settle: z.string().optional(),
    linear: z.boolean().optional(),
    contract_size: z.number().optional(),
    expiry_ts_us: tsUsSchema.optional(),
    last_price: z.number().optional(),
    mark_price: z.number().optional(),
    index_price: z.number().optional(),
    change_24h_pct: z.number().optional(),
    volume_24h_quote: z.number().optional(),
    funding_rate: z.number().optional().describe('Rate of the coming settlement, a fraction (0.0001 = 0.01%).'),
    predicted_funding_rate: z.number().optional(),
    funding_interval_hours: z.number().optional(),
    next_funding_ts_us: tsUsSchema.optional(),
    open_interest: z.number().optional().describe('Open contracts.'),
    open_interest_value: z.number().optional().describe('Open interest in the quote currency.'),
    ts_us: tsUsSchema.describe('When the server read the exchange.'),
    ts_precision: tsPrecisionSchema,
    unsupported: z.array(futuresStatsSectionSchema).describe('Sections the exchange does not offer.'),
    failed: z.array(futuresStatsSectionSchema).describe('Sections the exchange offers but failed to return this time.'),
  })
  .meta({ id: 'FuturesStats', description: 'Prices, funding and open interest of one derivatives market.' });
export type FuturesStats = z.infer<typeof futuresStatsSchema>;

export const marketInfoSchema = instrumentSchema
  .extend({
    base: z.string(),
    quote: z.string(),
    settle: z.string().nullable().optional(),
    active: z.boolean(),
    contract: z.boolean().describe('True for swaps and futures.'),
    linear: z.boolean().nullable().optional(),
    contract_size: z.number().nullable().optional(),
    expiry_ts_us: tsUsSchema.nullable().optional(),
    price_step: z.number().positive().nullable().describe('Smallest price change (tick size).'),
    amount_step: z.number().positive().nullable().describe('Smallest amount change (lot size).'),
    min_amount: z.number().nullable().optional(),
    max_amount: z.number().nullable().optional(),
    min_cost: z.number().nullable().optional(),
    min_price: z.number().nullable().optional(),
    max_price: z.number().nullable().optional(),
    trigger_orders: z.boolean().optional().describe('The exchange keeps trigger (stop) orders itself: orders.place takes trigger_price (1.9.0).'),
    attached_tp_sl: z.boolean().optional().describe('The exchange attaches a take profit and a stop loss to an entry: orders.place takes take_profit and stop_loss (1.9.0).'),
    order_leverage: z
      .boolean()
      .optional()
      .describe('Each order of this contract carries its own leverage: orders.place, orders.propose and conditional.create take leverage. Without one the exchange uses its own default, often 1. false: the leverage is a setting of the account, see account.setLeverage (1.29.0).'),
    margin_modes: z
      .array(marginModeSchema)
      .optional()
      .describe('Margin modes the server takes for margin orders, open orders, cancels and own trades on this exchange: cross, isolated. Empty when margin orders are not supported (1.34.0).'),
    margin_loans: z
      .array(marginLoanSchema)
      .optional()
      .describe('Loan choices the server takes on margin orders of this exchange: none, borrow, repay. Empty when margin orders are not supported (1.34.0).'),
  })
  .meta({ id: 'MarketInfo', description: 'Trading rules of one instrument: steps and limits.' });
export type MarketInfo = z.infer<typeof marketInfoSchema>;

export const exchangesSchema = z
  .object({
    exchanges: z.array(exchangeIdSchema).describe('Exchange ids, sorted.'),
  })
  .meta({ id: 'Exchanges', description: 'Exchanges the server can serve data for.' });
export type Exchanges = z.infer<typeof exchangesSchema>;

export const symbolsSchema = z
  .object({
    exchange: exchangeIdSchema,
    market: marketSchema,
    symbols: z.array(symbolSchema).describe('Active symbols, sorted.'),
  })
  .meta({ id: 'Symbols', description: 'Symbols of one exchange market.' });
export type Symbols = z.infer<typeof symbolsSchema>;
