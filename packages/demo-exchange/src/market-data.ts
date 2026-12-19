import { DemoExchangeError } from './errors';
import { fnv1a, unit } from './rng';
import { isStablecoin, listedSymbols, marketFor, tryMarketFor, type DemoMarket } from './markets';
import { valueNoise, type PriceModel } from './prices';
import { US_PER_DAY, US_PER_HOUR, US_PER_MINUTE, US_PER_MS, US_PER_SECOND } from './clock';

export type Rounding = 'round' | 'floor' | 'ceil';

/**
 * Round to a number of decimals through an integer, so results print short
 * (0.1 + 0.2 snaps to 0.3). A value within float noise of a step counts as on
 * the step: floor(2.9999999999999996) stays 3.
 */
export function snap(value: number, decimals: number, mode: Rounding = 'round'): number {
  const scale = 10 ** decimals;
  const scaled = value * scale;
  const nearest = Math.round(scaled);
  // A value already on the step lands a few ulps off it after the multiply (0.1 * 3 * 10
  // is 3.0000000000000004); only that float error counts as on the step, not a real fraction.
  const onStep = Math.abs(scaled - nearest) <= Math.abs(scaled) * 8 * Number.EPSILON;
  const n = mode === 'round' || onStep ? nearest : mode === 'floor' ? Math.floor(scaled) : Math.ceil(scaled);
  return n / scale + 0;
}

/** The book changes every 250 ms; current prices, the book and trades read time on this grid. */
export const BOOK_BUCKET_US = 250 * US_PER_MS;
/** Trades are invented per one-second slot, at most 6 a slot. */
export const TRADE_SLOT_US = US_PER_SECOND;
/** Funding of perpetuals settles every 8 hours: 00:00, 08:00 and 16:00 UTC. */
export const FUNDING_INTERVAL_US = 8 * US_PER_HOUR;

const WEEK_US = 7 * US_PER_DAY;
/** The Unix epoch was a Thursday; weekly candles open on Monday 00:00 UTC. */
const WEEK_OFFSET_US = 4 * US_PER_DAY;

export const TIMEFRAMES_US: Readonly<Record<string, number>> = {
  '1m': US_PER_MINUTE,
  '3m': 3 * US_PER_MINUTE,
  '5m': 5 * US_PER_MINUTE,
  '15m': 15 * US_PER_MINUTE,
  '30m': 30 * US_PER_MINUTE,
  '1h': US_PER_HOUR,
  '2h': 2 * US_PER_HOUR,
  '4h': 4 * US_PER_HOUR,
  '6h': 6 * US_PER_HOUR,
  '12h': 12 * US_PER_HOUR,
  '1d': US_PER_DAY,
  '1w': WEEK_US,
};
export const TIMEFRAMES: readonly string[] = Object.keys(TIMEFRAMES_US);

export const DEFAULT_BOOK_DEPTH = 50;
export const MAX_BOOK_DEPTH = 1000;
export const DEFAULT_TRADES = 100;
export const MAX_TRADES = 1000;
export const DEFAULT_CANDLES = 500;
export const MAX_CANDLES = 1000;

const HIGH_LOW_SAMPLES = 32;
const TICKER_SAMPLE_US = 15 * US_PER_MINUTE;
/** How many trade slots a scan may cross per trade asked for. */
const SLOTS_PER_TRADE = 64;

/** Length of a timeframe in µs. Throws BadRequest for one the venue lacks. */
export function timeframeUs(timeframe: string): number {
  // Own keys only: "constructor" or "toString" must not read Object.prototype.
  const us = Object.prototype.hasOwnProperty.call(TIMEFRAMES_US, timeframe) ? TIMEFRAMES_US[timeframe] : undefined;
  if (us === undefined) {
    throw new DemoExchangeError('BadRequest', `demo venue has no ${timeframe} candles; it has ${TIMEFRAMES.join(', ')}`);
  }
  return us;
}

/** Open time of the candle that holds tUs. */
export function candleOpenUs(tUs: number, tfUs: number): number {
  const offset = tfUs === WEEK_US ? WEEK_OFFSET_US : 0;
  return Math.floor((tUs - offset) / tfUs) * tfUs + offset;
}

function clampCount(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

/** Daily traded value of a currency across its markets, USD. */
function dailyNotionalUsd(seed: number, base: string): number {
  if (base === 'BTC') return 1.5e9;
  if (base === 'ETH') return 7e8;
  return 2e7 * 10 ** (1.5 * unit(seed, fnv1a(base), 11));
}

/** Value of an amount at a price, without float noise. */
export function costOf(price: number, amount: number, market: DemoMarket): number {
  return snap(price * amount, Math.min(12, market.priceDecimals + market.amountDecimals));
}

export interface BestPrices {
  tsUs: number;
  bid: number;
  ask: number;
}

export type BookLevel = [price: number, amount: number];

export interface DemoOrderBook {
  symbol: string;
  bids: BookLevel[];
  asks: BookLevel[];
  /** Start of the 250 ms bucket the book belongs to. */
  tsUs: number;
  /** Bucket number: grows by one every 250 ms. */
  nonce: number;
}

export interface DemoTrade {
  id: string;
  symbol: string;
  tsUs: number;
  side: 'buy' | 'sell';
  price: number;
  amount: number;
  cost: number;
}

export type DemoCandle = [tsUs: number, open: number, high: number, low: number, close: number, volume: number];

export interface DemoTicker {
  symbol: string;
  tsUs: number;
  last: number;
  open: number;
  high: number;
  low: number;
  close: number;
  bid: number;
  ask: number;
  bidVolume: number;
  askVolume: number;
  baseVolume: number;
  quoteVolume: number;
  vwap: number;
  change: number;
  percentage: number;
}

export type FuturesStatsSection = 'ticker' | 'fundingRate' | 'openInterest';

/** Derivatives statistics in the shape of the server contract (FuturesStats). */
export interface DemoFuturesStats {
  symbol: string;
  requestedSymbol: string;
  kind: 'swap' | 'future';
  base: string;
  quote: string;
  settle: string;
  linear: boolean;
  contractSize: number;
  expiryUs?: number;
  lastPrice: number;
  markPrice: number;
  indexPrice: number;
  change24hPercent: number;
  volume24hQuote: number;
  fundingRate?: number;
  predictedFundingRate?: number;
  fundingIntervalHours?: number;
  nextFundingUs?: number;
  openInterest: number;
  openInterestValue: number;
  asOfUs: number;
  unsupported: FuturesStatsSection[];
  failed: FuturesStatsSection[];
}

export interface TimeQuery {
  /** Earliest time to return, µs. Without it the latest items come back. */
  sinceUs?: number;
  limit?: number;
  /** Read the market as of this time instead of now. */
  atUs?: number;
}

interface Top extends BestPrices {
  bucket: number;
  mid: number;
  levelStep: number;
}

/** Book extremes of one minute, see MarketData.minuteTop. */
export interface MinuteTop {
  minAsk: number;
  maxBid: number;
}

/** Minutes of book extremes kept per exchange (about 35 days of one market). */
const MAX_CACHED_MINUTES = 50_000;

/**
 * Invented market data of one exchange. Every value is a pure function of the
 * seed, the exchange, the symbol and the time, so two servers with the same
 * seed and clock answer the same.
 */
export class MarketData {
  readonly seed: number;
  private readonly exKey: number;
  private readonly symbolKeys = new Map<string, number>();
  private readonly minuteTops = new Map<string, MinuteTop>();

  constructor(
    readonly exchangeId: string,
    private readonly prices: PriceModel,
    private readonly clock: () => number,
  ) {
    this.seed = prices.seed;
    this.exKey = fnv1a(exchangeId);
  }

  nowUs(): number {
    return this.clock();
  }

  /** The market of a symbol as of atUs (dated futures expire). Throws BadSymbol. */
  market(symbol: string, atUs: number = this.clock()): DemoMarket {
    return marketFor(symbol, atUs);
  }

  /** Every market the venue lists at atUs. */
  markets(atUs: number = this.clock()): DemoMarket[] {
    return listedSymbols(atUs).map(symbol => marketFor(symbol, atUs));
  }

  /** Mid price on the tick grid at tUs. */
  priceAt(market: DemoMarket, tUs: number): number {
    return Math.max(market.tick, snap(this.prices.mid(market, this.exchangeId, tUs), market.priceDecimals));
  }

  /**
   * Lowest ask and highest bid on the 60 whole seconds of one UTC minute
   * (minute = tUs / 60 s). Resting orders skip the minutes that cannot fill them;
   * the answer is cached, as every account of the exchange asks for the same minutes.
   */
  minuteTop(market: DemoMarket, minute: number): MinuteTop {
    const key = `${market.symbol}|${minute}`;
    const known = this.minuteTops.get(key);
    if (known !== undefined) return known;
    let minAsk = Number.POSITIVE_INFINITY;
    let maxBid = Number.NEGATIVE_INFINITY;
    const startUs = minute * US_PER_MINUTE;
    for (let s = 0; s < 60; s++) {
      const best = this.bestPrices(market, startUs + s * US_PER_SECOND);
      if (best.ask < minAsk) minAsk = best.ask;
      if (best.bid > maxBid) maxBid = best.bid;
    }
    const top: MinuteTop = { minAsk, maxBid };
    if (this.minuteTops.size >= MAX_CACHED_MINUTES) {
      const oldest = this.minuteTops.keys().next().value;
      if (oldest !== undefined) this.minuteTops.delete(oldest);
    }
    this.minuteTops.set(key, top);
    return top;
  }

  /** Best bid and ask at tUs: the top of the book of its 250 ms bucket. */
  bestPrices(market: DemoMarket, tUs: number): BestPrices {
    const top = this.top(market, Math.floor(tUs / BOOK_BUCKET_US));
    return { tsUs: top.tsUs, bid: top.bid, ask: top.ask };
  }

  orderBook(symbol: string, limit?: number, atUs: number = this.clock()): DemoOrderBook {
    const market = this.market(symbol, atUs);
    const depth = clampCount(limit, DEFAULT_BOOK_DEPTH, MAX_BOOK_DEPTH);
    const top = this.top(market, Math.floor(atUs / BOOK_BUCKET_US));
    const usd = this.usd(market.base, top.tsUs);
    return {
      symbol: market.symbol,
      bids: this.levels(market, top, -1, depth, usd),
      asks: this.levels(market, top, 1, depth, usd),
      tsUs: top.tsUs,
      nonce: top.bucket,
    };
  }

  /** Public trades, oldest first: from sinceUs forward, or the latest ones. */
  trades(symbol: string, query: TimeQuery = {}): DemoTrade[] {
    const atUs = query.atUs ?? this.clock();
    const market = this.market(symbol, atUs);
    const count = clampCount(query.limit, DEFAULT_TRADES, MAX_TRADES);
    const maxSlots = count * SLOTS_PER_TRADE;
    const lastSlot = Math.floor(atUs / TRADE_SLOT_US);
    const { sinceUs } = query;
    if (sinceUs !== undefined) {
      const out: DemoTrade[] = [];
      if (sinceUs > atUs) return out;
      for (let slot = Math.floor(sinceUs / TRADE_SLOT_US), seen = 0; slot <= lastSlot && seen < maxSlots; slot++, seen++) {
        for (const trade of this.slotTrades(market, slot)) {
          if (trade.tsUs < sinceUs || trade.tsUs > atUs) continue;
          out.push(trade);
          if (out.length === count) return out;
        }
      }
      return out;
    }
    const chunks: DemoTrade[][] = [];
    let total = 0;
    for (let slot = lastSlot, seen = 0; total < count && seen < maxSlots; slot--, seen++) {
      const chunk = this.slotTrades(market, slot).filter(trade => trade.tsUs <= atUs);
      if (chunk.length === 0) continue;
      chunks.push(chunk);
      total += chunk.length;
    }
    return chunks.reverse().flat().slice(-count);
  }

  /** Candles, oldest first: from sinceUs forward, or the latest ones. The last one is still open. */
  ohlcv(symbol: string, timeframe: string, query: TimeQuery = {}): DemoCandle[] {
    const tf = timeframeUs(timeframe);
    const atUs = query.atUs ?? this.clock();
    const market = this.market(symbol, atUs);
    const count = clampCount(query.limit, DEFAULT_CANDLES, MAX_CANDLES);
    const current = candleOpenUs(atUs, tf);
    let first = current - (count - 1) * tf;
    if (query.sinceUs !== undefined) {
      const open = candleOpenUs(query.sinceUs, tf);
      first = open < query.sinceUs ? open + tf : open;
    }
    const out: DemoCandle[] = [];
    for (let t0 = first; t0 <= current && out.length < count; t0 += tf) out.push(this.candle(market, t0, tf, atUs));
    return out;
  }

  /** 24-hour ticker. */
  ticker(symbol: string, atUs: number = this.clock()): DemoTicker {
    const market = this.market(symbol, atUs);
    const top = this.top(market, Math.floor(atUs / BOOK_BUCKET_US));
    const t = top.tsUs;
    const last = this.priceAt(market, t);
    const open = this.priceAt(market, t - US_PER_DAY);
    let high = Math.max(open, last);
    let low = Math.min(open, last);
    for (let s = (Math.floor((t - US_PER_DAY) / TICKER_SAMPLE_US) + 1) * TICKER_SAMPLE_US; s < t; s += TICKER_SAMPLE_US) {
      const p = this.priceAt(market, s);
      if (p > high) high = p;
      if (p < low) low = p;
    }
    const usd = this.usd(market.base, t);
    const bidVolume = this.levels(market, top, -1, 1, usd)[0]?.[1] ?? 0;
    const askVolume = this.levels(market, top, 1, 1, usd)[0]?.[1] ?? 0;
    const drift = 0.8 + 0.4 * unit(this.seed, this.key(market.symbol), Math.floor(t / US_PER_HOUR), 6);
    const baseVolume = snap(this.dailyVolume(market, usd) * drift, market.amountDecimals, 'floor');
    const vwap = snap((open + high + low + last) / 4, market.priceDecimals);
    const change = snap(last - open, market.priceDecimals);
    return {
      symbol: market.symbol,
      tsUs: t,
      last,
      open,
      high,
      low,
      close: last,
      bid: top.bid,
      ask: top.ask,
      bidVolume,
      askVolume,
      baseVolume,
      quoteVolume: snap(baseVolume * vwap, Math.min(8, market.priceDecimals)),
      vwap,
      change,
      percentage: snap((change / open) * 100, 4),
    };
  }

  /**
   * Statistics of a contract. A spot symbol or an expired future reads the
   * linear perpetual of the same pair, as the ccxt provider does; null for a
   * malformed symbol.
   */
  futuresStats(symbol: string, atUs: number = this.clock()): DemoFuturesStats | null {
    const requested = tryMarketFor(symbol, atUs);
    if (!requested) return null;
    const market =
      requested.contract && requested.active
        ? requested
        : marketFor(`${requested.base}/${requested.quote}:${requested.quote}`, atUs);
    const ticker = this.ticker(market.symbol, atUs);
    const t = ticker.tsUs;
    const usd = this.usd(market.base, t);
    const oiKey = (fnv1a(`${market.symbol}:oi`) ^ this.exKey) >>> 0;
    const oiDrift = 1 + 0.15 * valueNoise(this.seed, oiKey, 6 * US_PER_HOUR, t);
    const openInterest = snap(((dailyNotionalUsd(this.seed, market.base) * 0.25) / usd) * oiDrift, market.amountDecimals, 'floor');
    const stats: DemoFuturesStats = {
      symbol: market.symbol,
      requestedSymbol: symbol,
      kind: market.type === 'future' ? 'future' : 'swap',
      base: market.base,
      quote: market.quote,
      settle: market.settle ?? market.quote,
      linear: true,
      contractSize: 1,
      lastPrice: ticker.last,
      markPrice: ticker.last,
      indexPrice: snap(this.prices.index(market.base, market.quote, t), market.priceDecimals),
      change24hPercent: ticker.percentage,
      volume24hQuote: ticker.quoteVolume,
      openInterest,
      openInterestValue: snap(openInterest * ticker.last, 2),
      asOfUs: atUs,
      unsupported: [],
      failed: [],
    };
    if (market.type === 'future') {
      if (market.expiryUs !== undefined) stats.expiryUs = market.expiryUs;
    } else {
      const next = (Math.floor(t / FUNDING_INTERVAL_US) + 1) * FUNDING_INTERVAL_US;
      stats.fundingRate = this.fundingRate(market.base, t);
      stats.predictedFundingRate = this.fundingRate(market.base, next);
      stats.fundingIntervalHours = FUNDING_INTERVAL_US / US_PER_HOUR;
      stats.nextFundingUs = next;
    }
    return stats;
  }

  /** Funding rate per 8 hours at tUs: the 0.01% base plus half the premium wobble, within ±0.75%. */
  fundingRate(base: string, tUs: number): number {
    const premium = this.prices.premium(base, tUs);
    return snap(Math.min(0.0075, Math.max(-0.0075, 0.0001 + 0.5 * (premium - 0.0001))), 8);
  }

  private key(symbol: string): number {
    let k = this.symbolKeys.get(symbol);
    if (k === undefined) {
      if (this.symbolKeys.size >= 4096) this.symbolKeys.clear();
      k = (fnv1a(symbol) ^ this.exKey) >>> 0;
      this.symbolKeys.set(symbol, k);
    }
    return k;
  }

  private usd(code: string, tUs: number): number {
    return Math.exp(this.prices.logUsd(code, tUs));
  }

  /** Base units traded a day on this market. */
  private dailyVolume(market: DemoMarket, baseUsd: number): number {
    const quoteShare = market.quote === 'USDT' ? 1 : isStablecoin(market.quote) ? 0.25 : 0.05;
    const typeShare = market.type === 'swap' ? 2 : market.type === 'future' ? 0.1 : 1;
    return (dailyNotionalUsd(this.seed, market.base) * quoteShare * typeShare) / baseUsd;
  }

  private top(market: DemoMarket, bucket: number): Top {
    const tsUs = bucket * BOOK_BUCKET_US;
    const mid = this.prices.mid(market, this.exchangeId, tsUs);
    const { tick, priceDecimals: d } = market;
    const spread = Math.max(tick, mid * 0.0001 * (0.5 + unit(this.seed, this.key(market.symbol), bucket, 1)));
    const bid = Math.max(tick, snap(mid - spread / 2, d, 'floor'));
    let ask = snap(mid + spread / 2, d, 'ceil');
    if (ask <= bid) ask = snap(bid + tick, d);
    const levelStep = Math.max(tick, snap(mid * 0.00002, d, 'ceil'));
    return { tsUs, bucket, mid, bid, ask, levelStep };
  }

  /** One side of the book: levels a step apart, some missing, amounts growing with depth. */
  private levels(market: DemoMarket, top: Top, dir: 1 | -1, depth: number, baseUsd: number): BookLevel[] {
    const scale = 10 ** market.priceDecimals;
    const best = Math.round((dir > 0 ? top.ask : top.bid) * scale);
    const step = Math.round(top.levelStep * scale);
    const key = this.key(market.symbol);
    const side = dir > 0 ? 2 : 3;
    // Liquidity sits at prices: a level keeps its size for 2 s, the three best change every bucket.
    const slow = Math.floor(top.bucket / 8);
    const out: BookLevel[] = [];
    for (let i = 0; out.length < depth && i < depth * 2; i++) {
      const ticks = best + dir * i * step;
      if (ticks <= 0) break;
      if (i > 0 && unit(this.seed, key, ticks, side, slow) < 0.15) continue;
      const epoch = i < 3 ? top.bucket : slow;
      const usd = 250 * 100 ** unit(this.seed, key, ticks, side + 8, epoch) * (1 + i / 25);
      out.push([ticks / scale, Math.max(market.step, snap(usd / baseUsd, market.amountDecimals, 'floor'))]);
    }
    return out;
  }

  /** The trades of one second, 0 to 6, at the bid or ask of their moment. */
  private slotTrades(market: DemoMarket, slot: number): DemoTrade[] {
    const key = this.key(market.symbol);
    const n = Math.floor(7 * unit(this.seed, key, slot, 4) ** 1.6);
    if (n === 0) return [];
    const offsets: number[] = [];
    for (let j = 0; j < n; j++) offsets.push(Math.floor(unit(this.seed, key, slot, 16 + j) * TRADE_SLOT_US));
    offsets.sort((a, b) => a - b);
    const out: DemoTrade[] = [];
    for (let rank = 0; rank < n; rank++) {
      const tsUs = slot * TRADE_SLOT_US + offsets[rank]!;
      const top = this.top(market, Math.floor(tsUs / BOOK_BUCKET_US));
      const side = unit(this.seed, key, slot, 32 + rank) < 0.5 ? 'buy' : 'sell';
      const price = side === 'buy' ? top.ask : top.bid;
      const usd = 10 * 1000 ** unit(this.seed, key, slot, 48 + rank);
      const amount = Math.max(market.step, snap(usd / this.usd(market.base, tsUs), market.amountDecimals, 'floor'));
      out.push({ id: String(slot * 16 + rank), symbol: market.symbol, tsUs, side, price, amount, cost: costOf(price, amount, market) });
    }
    return out;
  }

  /** One candle. Open is the price at its open time, close the price at its end (or now), so candles join. */
  private candle(market: DemoMarket, t0: number, tf: number, atUs: number): [number, number, number, number, number, number] {
    const end = Math.min(t0 + tf, Math.floor(atUs / BOOK_BUCKET_US) * BOOK_BUCKET_US);
    const open = this.priceAt(market, t0);
    const close = this.priceAt(market, end);
    let high = Math.max(open, close);
    let low = Math.min(open, close);
    const stepUs = tf / HIGH_LOW_SAMPLES;
    for (let t = t0 + stepUs; t < end; t += stepUs) {
      const p = this.priceAt(market, t);
      if (p > high) high = p;
      if (p < low) low = p;
    }
    const draw = unit(this.seed, this.key(market.symbol), t0 / US_PER_MINUTE, tf / US_PER_MINUTE, 5);
    const full = this.dailyVolume(market, this.usd(market.base, t0)) * (tf / US_PER_DAY) * (0.4 + 1.2 * draw);
    const volume = snap(full * ((end - t0) / tf), market.amountDecimals, 'floor');
    return [t0, open, high, low, close, volume];
  }
}
