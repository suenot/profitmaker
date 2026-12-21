import type { FuturesStats as V1FuturesStats } from '@profitmaker/types';
import {
  usFromMs,
  type Balance,
  type Balances,
  type BookLevel,
  type Candle,
  type Candles,
  type Fee,
  type FuturesStats,
  type LedgerEntry,
  type Market,
  type MarketInfo,
  type MyTrade,
  type Order,
  type OrderBook,
  type OrderStatus,
  type Position,
  type Ticker,
  type Timeframe,
  type Trade,
  type Trades,
  type TsUs,
} from '@profitmaker/types/contract';
import type { InstrumentRequest } from './provider';

/**
 * ccxt-shaped answers (the built-in ccxt provider, the demo provider, module
 * providers) as contract v1. This used to happen in the browser
 * (ccxtServerProvider.ts, dataActions.ts, fetchingActions.ts). ccxt times are
 * whole milliseconds, so every value here has ts_precision 'ms'.
 */

type Raw = Record<string, any>;
export type PrecisionMode = 'tick' | 'decimals' | 'significant';

/** A finite number or null. */
export function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** A ccxt millisecond time as µs, or the fallback when the exchange gave none. */
function time(ms: unknown, fallback: TsUs): TsUs {
  const n = num(ms);
  return n === null || n < 0 ? fallback : usFromMs(n);
}

function level(raw: unknown): BookLevel | null {
  if (!Array.isArray(raw)) return null;
  const price = num(raw[0]);
  const amount = num(raw[1]);
  if (price === null || amount === null || amount < 0) return null;
  return [price, amount];
}

function levels(raw: unknown, depth?: number): BookLevel[] {
  if (!Array.isArray(raw)) return [];
  const out: BookLevel[] = [];
  for (const item of raw) {
    const l = level(item);
    if (l) out.push(l);
    if (depth !== undefined && out.length >= depth) break;
  }
  return out;
}

export function toTicker(raw: Raw, req: InstrumentRequest, now: TsUs): Ticker {
  return {
    exchange: req.exchange,
    market: req.market,
    symbol: req.symbol,
    ts_us: time(raw.timestamp, now),
    ts_precision: 'ms',
    bid: num(raw.bid),
    ask: num(raw.ask),
    last: num(raw.last ?? raw.close),
    bid_size: num(raw.bidVolume),
    ask_size: num(raw.askVolume),
    open_24h: num(raw.open),
    high_24h: num(raw.high),
    low_24h: num(raw.low),
    volume_24h_base: num(raw.baseVolume),
    volume_24h_quote: num(raw.quoteVolume),
    change_24h_pct: num(raw.percentage),
  };
}

export function toOrderBook(raw: Raw, req: InstrumentRequest, now: TsUs, depth?: number): OrderBook {
  return {
    exchange: req.exchange,
    market: req.market,
    symbol: req.symbol,
    ts_us: time(raw.timestamp, now),
    ts_precision: 'ms',
    bids: levels(raw.bids, depth),
    asks: levels(raw.asks, depth),
  };
}

/** One public trade; null when price, amount or time is missing. */
export function toTrade(raw: Raw): Trade | null {
  const price = num(raw.price);
  const amount = num(raw.amount);
  const ms = num(raw.timestamp);
  if (price === null || amount === null || amount < 0 || ms === null || ms < 0) return null;
  const side = raw.side === 'sell' ? 'sell' : 'buy';
  const id = raw.id !== undefined && raw.id !== null && String(raw.id) !== '' ? String(raw.id) : `${ms}:${price}:${amount}:${side}`;
  return { id, ts_us: usFromMs(ms), price, amount, side };
}

export function toTrades(raw: unknown, req: InstrumentRequest): Trades {
  const trades = (Array.isArray(raw) ? raw : [])
    .map((t) => toTrade(t as Raw))
    .filter((t): t is Trade => t !== null)
    .sort((a, b) => a.ts_us - b.ts_us);
  return { exchange: req.exchange, market: req.market, symbol: req.symbol, ts_precision: 'ms', trades };
}

/** One [ms, open, high, low, close, volume] row; null when a value is missing. */
export function toCandle(raw: unknown): Candle | null {
  if (!Array.isArray(raw)) return null;
  const [ms, open, high, low, close, volume] = raw.map(num);
  if (ms === null || ms === undefined || ms < 0 || open == null || high == null || low == null || close == null) return null;
  return { ts_us: usFromMs(ms), open, high, low, close, volume: Math.max(0, volume ?? 0) };
}

export function toCandles(raw: unknown, req: InstrumentRequest, timeframe: Timeframe): Candles {
  const candles = (Array.isArray(raw) ? raw : [])
    .map(toCandle)
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.ts_us - b.ts_us);
  return { exchange: req.exchange, market: req.market, symbol: req.symbol, timeframe, ts_precision: 'ms', candles };
}

/** Does a ccxt market belong to the contract market? */
export function inMarket(raw: Raw, market: Market): boolean {
  if (market === 'spot') return raw.spot === true || raw.type === 'spot';
  if (market === 'margin') return raw.margin === true;
  return raw.swap === true || raw.future === true || raw.type === 'swap' || raw.type === 'future';
}

/** A precision value as a step, by the exchange's precision mode. */
export function stepOf(value: unknown, mode: PrecisionMode | undefined): number | null {
  const n = num(value);
  if (n === null || n <= 0) return null;
  if (mode === 'tick') return n;
  if (mode === 'decimals') return Number.isInteger(n) ? Number((10 ** -n).toFixed(Math.min(n, 100))) : null;
  if (mode === 'significant') return null;
  // Mode unknown: a value above 1 is most likely a digit count, not a step.
  return n <= 1 ? n : null;
}

export function toMarketInfo(raw: Raw, req: InstrumentRequest, mode: PrecisionMode | undefined): MarketInfo {
  const limits = raw.limits ?? {};
  const expiry = num(raw.expiry);
  return {
    exchange: req.exchange,
    market: req.market,
    symbol: String(raw.symbol ?? req.symbol),
    base: String(raw.base ?? ''),
    quote: String(raw.quote ?? ''),
    settle: raw.settle ?? null,
    active: raw.active !== false,
    contract: raw.contract === true,
    linear: typeof raw.linear === 'boolean' ? raw.linear : null,
    contract_size: num(raw.contractSize),
    expiry_ts_us: expiry === null ? null : usFromMs(expiry),
    price_step: stepOf(raw.precision?.price, mode),
    amount_step: stepOf(raw.precision?.amount, mode),
    min_amount: num(limits.amount?.min),
    max_amount: num(limits.amount?.max),
    min_cost: num(limits.cost?.min),
    min_price: num(limits.price?.min),
    max_price: num(limits.price?.max),
  };
}

export function toFuturesStats(raw: V1FuturesStats, req: InstrumentRequest): FuturesStats {
  const section = (s: string) => (s === 'fundingRate' ? 'funding_rate' : s === 'openInterest' ? 'open_interest' : 'ticker') as FuturesStats['failed'][number];
  return {
    exchange: req.exchange,
    market: req.market,
    symbol: raw.symbol,
    requested_symbol: raw.requestedSymbol,
    kind: raw.kind,
    base: raw.base,
    quote: raw.quote,
    settle: raw.settle,
    linear: raw.linear,
    contract_size: raw.contractSize,
    expiry_ts_us: raw.expiryUs === undefined ? undefined : (raw.expiryUs as TsUs),
    last_price: raw.lastPrice,
    mark_price: raw.markPrice,
    index_price: raw.indexPrice,
    change_24h_pct: raw.change24hPercent,
    volume_24h_quote: raw.volume24hQuote,
    funding_rate: raw.fundingRate,
    predicted_funding_rate: raw.predictedFundingRate,
    funding_interval_hours: raw.fundingIntervalHours,
    next_funding_ts_us: raw.nextFundingUs === undefined ? undefined : (raw.nextFundingUs as TsUs),
    open_interest: raw.openInterest,
    open_interest_value: raw.openInterestValue,
    ts_us: raw.asOfUs as TsUs,
    // The server reads futures stats with millisecond times from the exchange.
    ts_precision: 'ms',
    unsupported: raw.unsupported.map(section),
    failed: raw.failed.map(section),
  };
}

// --- account ----------------------------------------------------------------

export function toBalances(raw: Raw, accountId: string, exchange: string, wallet: string | null, now: TsUs): Balances {
  const totals: Raw = raw.total ?? {};
  const frees: Raw = raw.free ?? {};
  const useds: Raw = raw.used ?? {};
  const codes = new Set([...Object.keys(totals), ...Object.keys(frees), ...Object.keys(useds)]);
  const balances: Balance[] = [];
  for (const currency of [...codes].sort()) {
    const free = num(frees[currency]);
    const used = num(useds[currency]);
    const total = num(totals[currency]) ?? (free !== null && used !== null ? free + used : null);
    if (!total && !free && !used) continue;
    balances.push({ currency, free, used, total });
  }
  return { account_id: accountId, exchange, wallet, ts_us: time(raw.timestamp, now), ts_precision: 'ms', balances };
}

function toFee(raw: unknown): Fee | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const cost = num(r.cost);
  if (cost === null || typeof r.currency !== 'string') return null;
  return { currency: r.currency, cost, rate: num(r.rate) };
}

const ORDER_STATUSES: ReadonlySet<string> = new Set(['open', 'closed', 'canceled', 'expired', 'rejected']);

function orderStatus(raw: unknown): OrderStatus {
  if (raw === 'cancelled') return 'canceled';
  return typeof raw === 'string' && ORDER_STATUSES.has(raw) ? (raw as OrderStatus) : 'open';
}

export function toOrder(raw: Raw, req: { exchange: string; market: Market }, now: TsUs): Order | null {
  if (raw.id === undefined || raw.id === null || typeof raw.symbol !== 'string') return null;
  const amount = num(raw.amount) ?? 0;
  const filled = num(raw.filled) ?? 0;
  const updated = num(raw.lastUpdateTimestamp ?? raw.lastTradeTimestamp);
  return {
    exchange: req.exchange,
    market: req.market,
    symbol: raw.symbol,
    id: String(raw.id),
    client_order_id: raw.clientOrderId ? String(raw.clientOrderId) : null,
    type: String(raw.type ?? 'limit'),
    side: raw.side === 'sell' ? 'sell' : 'buy',
    status: orderStatus(raw.status),
    price: num(raw.price),
    trigger_price: num(raw.triggerPrice ?? raw.stopPrice),
    take_profit_price: num(raw.takeProfitPrice),
    stop_loss_price: num(raw.stopLossPrice),
    average: num(raw.average),
    amount: Math.max(0, amount),
    filled: Math.max(0, filled),
    remaining: num(raw.remaining),
    cost: num(raw.cost),
    reduce_only: typeof raw.reduceOnly === 'boolean' ? raw.reduceOnly : null,
    post_only: typeof raw.postOnly === 'boolean' ? raw.postOnly : null,
    time_in_force: typeof raw.timeInForce === 'string' ? raw.timeInForce : null,
    fee: toFee(raw.fee),
    ts_us: time(raw.timestamp, now),
    ts_precision: 'ms',
    updated_ts_us: updated === null ? null : usFromMs(updated),
  };
}

export function toPosition(raw: Raw, req: { exchange: string; market: Market }, now: TsUs): Position | null {
  const contracts = num(raw.contracts);
  if (typeof raw.symbol !== 'string' || contracts === null || contracts === 0) return null;
  const side = raw.side === 'short' ? 'short' : raw.side === 'long' ? 'long' : contracts < 0 ? 'short' : 'long';
  const margin = raw.marginMode === 'isolated' || raw.marginMode === 'cross' ? raw.marginMode : null;
  return {
    exchange: req.exchange,
    market: req.market,
    symbol: raw.symbol,
    side,
    contracts: Math.abs(contracts),
    contract_size: num(raw.contractSize),
    entry_price: num(raw.entryPrice),
    mark_price: num(raw.markPrice),
    liquidation_price: num(raw.liquidationPrice),
    notional: num(raw.notional),
    unrealized_pnl: num(raw.unrealizedPnl),
    realized_pnl: num(raw.realizedPnl),
    leverage: num(raw.leverage),
    margin_mode: margin,
    collateral: num(raw.collateral),
    ts_us: time(raw.timestamp, now),
    ts_precision: 'ms',
  };
}

export function toMyTrade(raw: Raw, req: { exchange: string; market: Market }): MyTrade | null {
  const base = toTrade(raw);
  if (!base || typeof raw.symbol !== 'string') return null;
  const tm = raw.takerOrMaker === 'taker' || raw.takerOrMaker === 'maker' ? raw.takerOrMaker : null;
  return {
    exchange: req.exchange,
    market: req.market,
    symbol: raw.symbol,
    id: base.id,
    order_id: raw.order ? String(raw.order) : null,
    side: base.side,
    price: base.price,
    amount: base.amount,
    cost: num(raw.cost),
    fee: toFee(raw.fee),
    taker_or_maker: tm,
    ts_us: base.ts_us,
    ts_precision: 'ms',
  };
}

/**
 * A ccxt ledger entry as a contract one; null without a currency. The amount
 * is unsigned: ccxt gives the sign in `direction` (some exchanges sign the
 * amount instead, and the sign then gives the direction).
 */
export function toLedgerEntry(raw: Raw, now: TsUs): LedgerEntry | null {
  if (typeof raw.currency !== 'string' || !raw.currency) return null;
  const amount = num(raw.amount) ?? 0;
  const direction = raw.direction === 'in' || raw.direction === 'out' ? raw.direction : amount < 0 ? 'out' : amount > 0 ? 'in' : null;
  const ts = time(raw.timestamp, now);
  const text = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v));
  return {
    id: text(raw.id) ?? `${ts}-${raw.currency}-${text(raw.referenceId) ?? amount}`,
    type: typeof raw.type === 'string' && raw.type ? raw.type.toLowerCase() : 'transaction',
    direction,
    currency: raw.currency,
    amount: Math.abs(amount),
    balance_after: num(raw.after),
    fee: toFee(raw.fee),
    status: text(raw.status),
    reference_id: text(raw.referenceId),
    wallet: text(raw.account),
    ts_us: ts,
    ts_precision: 'ms',
  };
}
