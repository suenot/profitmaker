import { US_PER_DAY, US_PER_MINUTE, US_PER_SECOND } from './clock';
import { DemoExchangeError, type DemoErrorName } from './errors';
import { costOf, snap, type MarketData, type MinuteTop } from './market-data';
import type { DemoMarket } from './markets';

/** Wallets of a paper account. Funds move between them only by transfer. */
export type WalletId = 'spot' | 'funding' | 'future';

export const WALLETS: readonly { readonly id: WalletId; readonly label: string }[] = [
  { id: 'spot', label: 'Spot' },
  { id: 'funding', label: 'Funding' },
  { id: 'future', label: 'USDⓈ-M Futures' },
];

/** Currencies the futures wallet holds and settles contracts in. */
export const MARGIN_CURRENCIES: readonly string[] = ['USDT', 'USDC'];
/** Leverage of a contract until the owner sets another one. */
export const DEFAULT_LEVERAGE = 10;
/** Maintenance margin as a share of the position notional. */
export const MAINTENANCE_MARGIN_RATE = 0.004;
/** A resting order looks at most this far back for a price that fills it. */
export const FILL_LOOKBACK_US = 7 * US_PER_DAY;
/** Resting orders are checked against the book on every whole second, whatever the call cadence. */
export const CROSS_STEP_US = US_PER_SECOND;

export type OrderScope = 'spot' | 'derivatives';
export type OrderType = 'market' | 'limit';
export type OrderSide = 'buy' | 'sell';
export type TimeInForce = 'GTC' | 'IOC' | 'FOK' | 'PO';
export type OrderStatus = 'open' | 'closed' | 'canceled';
/** A trigger order fires when the market rises to its level (above) or falls to it (below). */
export type TriggerDirection = 'above' | 'below';
export type LedgerType = 'transaction' | 'trade' | 'fee' | 'transfer';

export interface PaperBalance {
  free: number;
  used: number;
  total: number;
}

export interface PaperFee {
  cost: number;
  currency: string;
}

export interface PaperOrder {
  id: string;
  clientOrderId?: string;
  symbol: string;
  type: OrderType;
  side: OrderSide;
  timeInForce: TimeInForce;
  postOnly: boolean;
  reduceOnly: boolean;
  price?: number;
  amount: number;
  filled: number;
  remaining: number;
  cost: number;
  average?: number;
  status: OrderStatus;
  tsUs: number;
  lastTradeTsUs?: number;
  lastUpdateTsUs: number;
  fee: PaperFee;
  /** A trigger order waits off the book until the market reaches this level, then goes out as its type. */
  triggerPrice?: number;
  triggerDirection?: TriggerDirection;
  /** When the trigger fired. */
  triggeredTsUs?: number;
  /** Levels attached to an entry: once it fills, a take profit and a stop loss for what filled, one canceling the other. */
  takeProfitPrice?: number;
  stopLossPrice?: number;
}

export interface PaperTrade {
  id: string;
  orderId: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  takerOrMaker: 'taker' | 'maker';
  price: number;
  amount: number;
  cost: number;
  fee: PaperFee & { rate: number };
  /** Profit or loss the fill closed, in the settle currency. Contracts only. */
  realizedPnl?: number;
  tsUs: number;
}

export interface PaperPosition {
  symbol: string;
  side: 'long' | 'short';
  contracts: number;
  contractSize: number;
  entryPrice: number;
  markPrice: number;
  notional: number;
  leverage: number;
  initialMargin: number;
  maintenanceMargin: number;
  unrealizedPnl: number;
  /** Estimate as if the position were isolated: the venue does not liquidate. */
  liquidationPrice: number;
  marginMode: 'cross';
  percentage: number;
  tsUs: number;
}

export interface LedgerEntry {
  id: string;
  tsUs: number;
  wallet: WalletId;
  type: LedgerType;
  direction: 'in' | 'out';
  code: string;
  amount: number;
  before: number;
  after: number;
  /** Order fill, transfer or deposit the entry belongs to. */
  referenceId: string;
  /** The other wallet of a transfer. */
  referenceWallet?: WalletId;
}

export interface TransferRecord {
  id: string;
  code: string;
  amount: number;
  from: WalletId;
  to: WalletId;
  status: 'ok';
  tsUs: number;
}

export interface CreateOrderRequest {
  symbol: string;
  type: string;
  side: string;
  amount: number;
  price?: number;
  timeInForce?: string;
  postOnly?: boolean;
  reduceOnly?: boolean;
  clientOrderId?: string;
  /** Makes it a trigger order: it waits until the market reaches this price. */
  triggerPrice?: number;
  /** above or below; without it, from where the trigger sits against the current price. */
  triggerDirection?: string;
  /** Attaches a take profit and a stop loss to the entry (plain orders only). */
  takeProfitPrice?: number;
  stopLossPrice?: number;
  /**
   * The order carries its leverage, as on KuCoin. The account keeps one for each
   * contract, so it becomes that of the contract, unless the order only reduces.
   */
  leverage?: number;
}

export interface TransferRequest {
  code: string;
  amount: number;
  from: string;
  to: string;
}

export interface ListFilter {
  scope?: OrderScope;
  symbol?: string;
  sinceUs?: number;
  limit?: number;
}

export interface LedgerFilter {
  code?: string;
  wallet?: WalletId;
  sinceUs?: number;
  limit?: number;
}

export interface LeverageSetting {
  symbol: string;
  leverage: number;
}

export interface SetLeverageOutcome {
  symbol: string;
  leverage: number;
  previous: number;
  unchanged: boolean;
}

/** Compares two ids by value: ids are decimal strings without leading zeros, so a shorter one is smaller. */
function compareIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** Drops float noise: 14 significant digits, and zero below 1e-12. */
export function tidy(x: number): number {
  return Math.abs(x) < 1e-12 ? 0 : Number(x.toPrecision(14));
}

/** A signed position after a signed fill. */
export interface PositionChange {
  size: number;
  entryPrice: number;
  /** PnL the fill realizes on the part of the position it closes. */
  realized: number;
}

/** What a fill of a signed delta at price does to a position: adds at the average entry, or closes and flips. */
export function nextPosition(size: number, entryPrice: number, delta: number, price: number): PositionChange {
  const next = tidy(size + delta);
  if (size === 0 || Math.sign(size) === Math.sign(delta)) {
    return { size: next, entryPrice: (Math.abs(size) * entryPrice + Math.abs(delta) * price) / Math.abs(next), realized: 0 };
  }
  const realized = tidy(Math.min(Math.abs(delta), Math.abs(size)) * (price - entryPrice) * Math.sign(size));
  if (next === 0) return { size: 0, entryPrice: 0, realized };
  return { size: next, entryPrice: Math.sign(next) === Math.sign(size) ? entryPrice : price, realized };
}

/** Keeps the newest MAX_HISTORY items of a list. */
function dropOldest(list: unknown[]): void {
  if (list.length > MAX_HISTORY) list.splice(0, list.length - MAX_HISTORY);
}

/** Items sorted by time: from sinceUs on, the first limit of them; without sinceUs, the last limit. */
export function windowed<T extends { tsUs: number }>(items: readonly T[], sinceUs?: number, limit?: number): T[] {
  const max = limit === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(limit));
  if (sinceUs !== undefined) {
    const out: T[] = [];
    for (const item of items) {
      if (item.tsUs < sinceUs) continue;
      if (out.length >= max) break;
      out.push(item);
    }
    return out;
  }
  return max >= items.length ? items.slice() : items.slice(items.length - max);
}

export function isWalletId(value: string): value is WalletId {
  return value === 'spot' || value === 'funding' || value === 'future';
}

function isOrderType(value: string): value is OrderType {
  return value === 'market' || value === 'limit';
}

function isSide(value: string): value is OrderSide {
  return value === 'buy' || value === 'sell';
}

function isTimeInForce(value: string): value is TimeInForce {
  return value === 'GTC' || value === 'IOC' || value === 'FOK' || value === 'PO';
}

function fail(name: DemoErrorName, message: string): never {
  throw new DemoExchangeError(name, message);
}

function copyOrder(order: PaperOrder): PaperOrder {
  return { ...order, fee: { ...order.fee } };
}

function copyTrade(trade: PaperTrade): PaperTrade {
  return { ...trade, fee: { ...trade.fee } };
}

interface Holding {
  total: number;
  /** Funds locked by resting orders. Position margin is computed, not stored. */
  used: number;
}

interface Lock {
  wallet: WalletId;
  code: string;
  amount: number;
}

interface OrderState {
  order: PaperOrder;
  market: DemoMarket;
  lock?: Lock;
  /** What a resting contract order locks margin for, to re-price the lock when leverage changes. */
  margin?: { notional: number; fee: number };
  /** A trigger order not fired yet: what it sends when the market reaches its level. */
  held?: CreateOrderRequest;
  /** Take profit and stop loss still to attach once the entry fills. */
  legs?: { takeProfit?: number; stopLoss?: number };
  /** The other leg of a take profit and stop loss pair: the first to fire cancels it. */
  oco?: OrderState;
}

interface PositionState {
  market: DemoMarket;
  /** Signed: positive is long. */
  size: number;
  entryPrice: number;
  updatedUs: number;
}

/** Ids of orders, trades, ledger entries and transfers count up from here on a frozen clock. */
export const ID_BASE = 1_000_000;
/** Closed orders, trades, ledger entries and transfers one account keeps; older ones are dropped. */
export const MAX_HISTORY = 500;
/** Resting orders one account may hold. */
export const MAX_OPEN_ORDERS = 200;
/** Symbols one account may place orders on or set leverage for. */
export const MAX_SYMBOLS = 200;
const TRANSFER_DECIMALS = 8;
const CURRENCY_CODE = /^[A-Z0-9]{1,20}$/;

/**
 * A paper trading account on invented market data.
 *
 * Orders that cross the book fill at once as taker at the top of the book, in full.
 * Resting limit orders fill as maker at their price once the invented market reaches it,
 * checked on whole seconds; every call first replays the time since the previous call.
 * Time never goes back: a call dated before the previous one runs at the previous one's time.
 * A contract fill that opens or grows exposure must leave the free collateral of its settle
 * currency at zero or more. A fill that only reduces a position always goes through: there
 * are no liquidations, so a losing position can take the wallet below zero.
 * An account keeps the MAX_HISTORY orders that closed last and its last MAX_HISTORY trades, ledger
 * entries and transfers, holds at most MAX_OPEN_ORDERS resting orders and uses at most MAX_SYMBOLS
 * symbols, so a busy account stays bounded in memory.
 */
export class PaperAccount {
  private readonly holdings = new Map<WalletId, Map<string, Holding>>();
  private readonly orderStates: OrderState[] = [];
  private readonly orderById = new Map<string, OrderState>();
  private readonly resting = new Set<OrderState>();
  /** Closed and canceled orders in the order they closed; the first ones are dropped past MAX_HISTORY. */
  private readonly closedStates = new Set<OrderState>();
  private readonly contractBySymbol = new Map<string, boolean>();
  private readonly fills: PaperTrade[] = [];
  private readonly entries: LedgerEntry[] = [];
  private readonly transferLog: TransferRecord[] = [];
  private readonly positionBySymbol = new Map<string, PositionState>();
  private readonly leverageBySymbol = new Map<string, number>();
  /** Symbols the account placed orders on or set leverage for; capped at MAX_SYMBOLS. */
  private readonly symbols = new Set<string>();
  private lastUs = Number.NEGATIVE_INFINITY;
  /** Hands out the next id; a venue shares one sequence across its accounts. */
  private readonly nextId: () => string;

  constructor(
    readonly data: MarketData,
    nextId?: () => string,
  ) {
    let last = ID_BASE;
    this.nextId = nextId ?? (() => String((last += 1)));
  }

  /** Credits funds from outside the venue. */
  deposit(wallet: WalletId, code: string, amount: number, atUs?: number): LedgerEntry {
    const t = this.at(atUs);
    const w = this.walletId(wallet);
    const c = this.currency(code);
    if (!(amount > 0 && Number.isFinite(amount))) fail('BadRequest', 'deposit amount must be a positive number');
    if (w === 'future' && !MARGIN_CURRENCIES.includes(c)) {
      fail('BadRequest', `the futures wallet holds only ${MARGIN_CURRENCIES.join(' and ')}`);
    }
    return this.post(w, 'transaction', c, tidy(amount), this.nextId(), t);
  }

  /** Balances of one wallet. In the futures wallet, used includes position margin. */
  balance(wallet: WalletId, atUs?: number): Record<string, PaperBalance> {
    this.at(atUs);
    const w = this.walletId(wallet);
    const out: Record<string, PaperBalance> = {};
    for (const [code, h] of this.walletMap(w)) {
      const used = tidy(h.used + (w === 'future' ? this.positionMargin(code) : 0));
      if (h.total === 0 && used === 0) continue;
      out[code] = { free: tidy(h.total - used), used, total: h.total };
    }
    return out;
  }

  /** Funds a new order or transfer may use; in the futures wallet, net of unrealized losses. */
  available(wallet: WalletId, code: string, atUs?: number): number {
    const t = this.at(atUs);
    return this.free(this.walletId(wallet), this.currency(code), t);
  }

  /** What each currency of a wallet can transfer out now. */
  walletFree(wallet: WalletId, atUs?: number): Record<string, number> {
    const t = this.at(atUs);
    const w = this.walletId(wallet);
    const out: Record<string, number> = {};
    for (const code of this.walletMap(w).keys()) {
      const free = this.free(w, code, t);
      if (free > 0) out[code] = free;
    }
    return out;
  }

  createOrder(request: CreateOrderRequest, atUs?: number): PaperOrder {
    const t = this.at(atUs);
    if (request.leverage === undefined || request.reduceOnly === true) return this.place(request, t);
    const { symbol, previous } = this.setLeverage(request.leverage, request.symbol, t);
    try {
      return this.place(request, t);
    } catch (error) {
      this.setLeverage(previous, symbol, t);
      throw error;
    }
  }

  private place(request: CreateOrderRequest, t: number): PaperOrder {
    if (request.triggerPrice !== undefined) return copyOrder(this.hold(request, t).order);
    return this.submit(request, t);
  }

  /**
   * Places an order at time t: at once as taker when it crosses the book, else it
   * rests. `held` is a trigger order whose level the market reached: it keeps its id.
   */
  private submit(request: CreateOrderRequest, t: number, held?: OrderState): PaperOrder {
    const market = this.data.market(request.symbol, t);
    if (!market.active) fail('BadRequest', `market ${market.symbol} has expired`);
    this.checkSymbol(market.symbol);
    const { type, side } = request;
    if (!isOrderType(type)) fail('NotSupported', `the demo venue does not support ${String(type)} orders`);
    if (!isSide(side)) fail('BadRequest', 'order side must be buy or sell');
    const timeInForce = (request.timeInForce ?? 'GTC').toUpperCase();
    if (!isTimeInForce(timeInForce)) fail('BadRequest', `time in force ${timeInForce} is not supported`);
    const postOnly = request.postOnly === true || timeInForce === 'PO';
    const reduceOnly = request.reduceOnly === true;
    if (type === 'market' && postOnly) fail('InvalidOrder', 'a market order cannot be post-only');
    if (reduceOnly && !market.contract) fail('BadRequest', 'reduce-only orders are for contracts only');
    const settle = market.contract ? this.settleOf(market) : undefined;
    if (!(request.amount > 0 && Number.isFinite(request.amount))) fail('BadRequest', 'order amount must be a positive number');
    let amount = snap(request.amount, market.amountDecimals, 'floor');
    if (amount <= 0) fail('InvalidOrder', `order amount must be at least ${market.step}`);
    let price: number | undefined;
    if (type === 'limit') {
      if (request.price === undefined) fail('ArgumentsRequired', 'a limit order needs a price');
      if (!(request.price > 0 && Number.isFinite(request.price))) fail('BadRequest', 'order price must be a positive number');
      price = snap(request.price, market.priceDecimals);
      if (price <= 0) fail('InvalidOrder', `order price must be at least ${market.tick}`);
    }
    const best = this.data.bestPrices(market, t);
    const touch = side === 'buy' ? best.ask : best.bid;
    const crosses = price === undefined || (side === 'buy' ? price >= best.ask : price <= best.bid);
    if (crosses && postOnly) fail('InvalidOrder', 'a post-only order would take liquidity');
    const size = this.positionBySymbol.get(market.symbol)?.size ?? 0;
    const direction = side === 'buy' ? 1 : -1;
    if (reduceOnly) {
      if (size === 0 || Math.sign(size) === direction) {
        fail('InvalidOrder', `a reduce-only order would not reduce the ${market.symbol} position`);
      }
      if (crosses) amount = Math.min(amount, Math.abs(size));
    }
    const refPrice = crosses || price === undefined ? touch : price;
    const legs = this.legsOf(request, market, side, refPrice);
    const cost = costOf(refPrice, amount, market);
    if (!reduceOnly && cost < market.minCost) {
      fail('InvalidOrder', `order value ${cost} is below the minimum ${market.minCost}`);
    }
    if (!held && !crosses && timeInForce !== 'IOC' && timeInForce !== 'FOK' && this.resting.size >= MAX_OPEN_ORDERS) {
      fail('InvalidOrder', `an account can hold at most ${MAX_OPEN_ORDERS} open orders`);
    }
    let state: OrderState;
    if (held) {
      state = held;
      state.order.amount = amount;
      state.order.remaining = amount;
      state.order.lastUpdateTsUs = t;
    } else {
      const fresh: PaperOrder = {
        id: this.nextId(),
        symbol: market.symbol,
        type,
        side,
        timeInForce,
        postOnly,
        reduceOnly,
        amount,
        filled: 0,
        remaining: amount,
        cost: 0,
        status: 'open',
        tsUs: t,
        lastUpdateTsUs: t,
        fee: { cost: 0, currency: settle ?? market.quote },
      };
      if (price !== undefined) fresh.price = price;
      if (request.clientOrderId !== undefined) fresh.clientOrderId = request.clientOrderId;
      if (legs.takeProfit !== undefined) fresh.takeProfitPrice = legs.takeProfit;
      if (legs.stopLoss !== undefined) fresh.stopLossPrice = legs.stopLoss;
      state = { order: fresh, market };
      if (legs.takeProfit !== undefined || legs.stopLoss !== undefined) state.legs = legs;
    }
    const { order } = state;
    if (!crosses && (timeInForce === 'IOC' || timeInForce === 'FOK')) {
      if (held) {
        this.close(state, 'canceled', t);
      } else {
        order.status = 'canceled';
        this.remember(state);
      }
      return copyOrder(order);
    }
    const rate = crosses ? market.taker : market.maker;
    if (settle === undefined) {
      const [code, need]: [string, number] = side === 'buy' ? [market.quote, tidy(cost * (1 + rate))] : [market.base, amount];
      this.require('spot', code, need, t);
      if (!crosses) this.lock(state, 'spot', code, need);
    } else {
      // Collateral counts what the position would become. An order that only reduces it
      // always goes through; one that opens exposure must leave free collateral.
      const closing = size !== 0 && Math.sign(size) !== direction ? Math.min(amount, Math.abs(size)) : 0;
      const opening = tidy(amount - closing);
      const fee = tidy(cost * rate);
      if (crosses && opening > 0) {
        const has = this.free('future', settle, t);
        const after = tidy(has + this.fillEffect(market, direction * amount, touch, fee, t));
        if (after + 1e-9 < 0) {
          fail('InsufficientFunds', `not enough ${settle} in the future wallet: ${has} free, ${after} after this order`);
        }
      } else if (!crosses && opening > 0) {
        const notional = opening * refPrice;
        const need = tidy(notional / this.leverageOf(market.symbol) + fee);
        this.require('future', settle, need, t);
        this.lock(state, 'future', settle, need);
        state.margin = { notional, fee };
      }
    }
    if (!held) this.remember(state);
    if (crosses) this.fill(state, touch, amount, t, 'taker');
    return copyOrder(order);
  }

  /** Take profit and stop loss of an entry, on the tick: each on its side of the price the entry fills at. */
  private legsOf(request: CreateOrderRequest, market: DemoMarket, side: OrderSide, entry: number): { takeProfit?: number; stopLoss?: number } {
    const out: { takeProfit?: number; stopLoss?: number } = {};
    const buy = side === 'buy';
    for (const [key, raw] of [
      ['takeProfit', request.takeProfitPrice],
      ['stopLoss', request.stopLossPrice],
    ] as const) {
      if (raw === undefined) continue;
      const name = key === 'takeProfit' ? 'take profit' : 'stop loss';
      if (!(raw > 0 && Number.isFinite(raw))) fail('BadRequest', `the ${name} price must be a positive number`);
      const level = snap(raw, market.priceDecimals);
      const above = key === 'takeProfit' ? buy : !buy;
      if (above ? !(level > entry) : !(level < entry)) {
        fail('InvalidOrder', `the ${name} of a ${side} must be ${above ? 'above' : 'below'} the entry price ${entry}`);
      }
      out[key] = level;
    }
    return out;
  }

  /**
   * Keeps a trigger order off the book until the market reaches its level. Funds are
   * checked when it fires, as the exchange would place it then. A level the market
   * already reached is refused, unless `fireNow` (a leg attached to a fill), which fires it at once.
   */
  private hold(request: CreateOrderRequest, t: number, fireNow = false): OrderState {
    const market = this.data.market(request.symbol, t);
    if (!market.active) fail('BadRequest', `market ${market.symbol} has expired`);
    this.checkSymbol(market.symbol);
    const { type, side } = request;
    if (!isOrderType(type)) fail('NotSupported', `the demo venue does not support ${String(type)} orders`);
    if (!isSide(side)) fail('BadRequest', 'order side must be buy or sell');
    const timeInForce = (request.timeInForce ?? 'GTC').toUpperCase();
    if (!isTimeInForce(timeInForce)) fail('BadRequest', `time in force ${timeInForce} is not supported`);
    if (request.postOnly === true || timeInForce === 'PO') fail('InvalidOrder', 'a trigger order cannot be post-only');
    const reduceOnly = request.reduceOnly === true;
    if (reduceOnly && !market.contract) fail('BadRequest', 'reduce-only orders are for contracts only');
    if (request.takeProfitPrice !== undefined || request.stopLossPrice !== undefined) {
      fail('NotSupported', 'the demo venue attaches a take profit and a stop loss to plain orders only');
    }
    if (!(request.amount > 0 && Number.isFinite(request.amount))) fail('BadRequest', 'order amount must be a positive number');
    const amount = snap(request.amount, market.amountDecimals, 'floor');
    if (amount <= 0) fail('InvalidOrder', `order amount must be at least ${market.step}`);
    let price: number | undefined;
    if (type === 'limit') {
      if (request.price === undefined) fail('ArgumentsRequired', 'a limit order needs a price');
      if (!(request.price > 0 && Number.isFinite(request.price))) fail('BadRequest', 'order price must be a positive number');
      price = snap(request.price, market.priceDecimals);
      if (price <= 0) fail('InvalidOrder', `order price must be at least ${market.tick}`);
    }
    const raw = request.triggerPrice ?? NaN;
    if (!(raw > 0 && Number.isFinite(raw))) fail('BadRequest', 'trigger price must be a positive number');
    const triggerPrice = snap(raw, market.priceDecimals);
    if (triggerPrice <= 0) fail('InvalidOrder', `trigger price must be at least ${market.tick}`);
    const direction = request.triggerDirection ?? (triggerPrice >= this.data.priceAt(market, t) ? 'above' : 'below');
    if (direction !== 'above' && direction !== 'below') fail('BadRequest', 'trigger direction must be above or below');
    const reached = this.reached(market, direction, triggerPrice, t);
    if (reached && !fireNow) fail('InvalidOrder', `the market already reached the trigger price ${triggerPrice}: the order would fire at once`);
    if (this.resting.size >= MAX_OPEN_ORDERS) fail('InvalidOrder', `an account can hold at most ${MAX_OPEN_ORDERS} open orders`);
    const settle = market.contract ? this.settleOf(market) : undefined;
    const order: PaperOrder = {
      id: this.nextId(),
      symbol: market.symbol,
      type,
      side,
      timeInForce,
      postOnly: false,
      reduceOnly,
      amount,
      filled: 0,
      remaining: amount,
      cost: 0,
      status: 'open',
      tsUs: t,
      lastUpdateTsUs: t,
      fee: { cost: 0, currency: settle ?? market.quote },
      triggerPrice,
      triggerDirection: direction,
    };
    if (price !== undefined) order.price = price;
    if (request.clientOrderId !== undefined) order.clientOrderId = request.clientOrderId;
    const sent: CreateOrderRequest = { symbol: market.symbol, type, side, amount, timeInForce };
    if (price !== undefined) sent.price = price;
    if (reduceOnly) sent.reduceOnly = true;
    const state: OrderState = { order, market, held: sent };
    this.remember(state);
    if (reached) this.fire(state, t);
    return state;
  }

  /** Whether the market is at a trigger level: a bid at or above it (above), an ask at or below it (below). */
  private reached(market: DemoMarket, direction: TriggerDirection, level: number, tUs: number): boolean {
    const best = this.data.bestPrices(market, tUs);
    return direction === 'above' ? best.bid >= level : best.ask <= level;
  }

  /**
   * A trigger order whose level the market reached goes out as its type at that
   * second; its other leg is canceled first. One the account cannot fund, or a
   * reduce-only one with nothing to reduce, is canceled.
   */
  private fire(state: OrderState, tUs: number): void {
    const request = state.held;
    if (!request || state.order.status !== 'open') return;
    delete state.held;
    const sibling = state.oco;
    if (sibling) {
      delete state.oco;
      delete sibling.oco;
      if (sibling.order.status === 'open') this.close(sibling, 'canceled', tUs);
    }
    state.order.triggeredTsUs = tUs;
    try {
      this.submit(request, tUs, state);
    } catch {
      if (state.order.status === 'open') this.close(state, 'canceled', tUs);
    }
  }

  /** Once an entry with a take profit or stop loss has filled, places them for what filled: trigger orders, one canceling the other. */
  private attachLegs(state: OrderState, tUs: number): void {
    const { legs, order, market } = state;
    if (!legs || order.filled <= 0) return;
    delete state.legs;
    const buy = order.side === 'buy';
    const close: CreateOrderRequest = { symbol: order.symbol, type: 'market', side: buy ? 'sell' : 'buy', amount: order.filled };
    if (market.contract) close.reduceOnly = true;
    const made: OrderState[] = [];
    for (const [level, direction] of [
      [legs.takeProfit, buy ? 'above' : 'below'],
      [legs.stopLoss, buy ? 'below' : 'above'],
    ] as const) {
      if (level === undefined) continue;
      let leg: OrderState;
      try {
        leg = this.hold({ ...close, triggerPrice: level, triggerDirection: direction }, tUs, true);
      } catch {
        continue; // The account cannot hold more orders: the leg is not placed.
      }
      if (leg.order.triggeredTsUs !== undefined) {
        // The market already passed this level: it fired at once and closed what filled, so no other leg stays.
        for (const m of made) if (m.order.status === 'open') this.close(m, 'canceled', tUs);
        return;
      }
      made.push(leg);
    }
    const [a, b] = made;
    if (a && b && a.order.status === 'open' && b.order.status === 'open') {
      a.oco = b;
      b.oco = a;
    }
  }

  cancelOrder(id: string, symbol?: string, atUs?: number): PaperOrder {
    const t = this.at(atUs);
    const state = this.orderById.get(String(id));
    if (!state || state.order.status !== 'open' || (symbol !== undefined && state.order.symbol !== symbol)) {
      fail('OrderNotFound', `order ${id} is not open`);
    }
    this.close(state, 'canceled', t);
    return copyOrder(state.order);
  }

  order(id: string, symbol?: string, atUs?: number): PaperOrder {
    this.at(atUs);
    const state = this.orderById.get(String(id));
    if (!state || (symbol !== undefined && state.order.symbol !== symbol)) fail('OrderNotFound', `order ${id} does not exist`);
    return copyOrder(state.order);
  }

  orders(filter: ListFilter = {}, atUs?: number): PaperOrder[] {
    this.at(atUs);
    const list = this.orderStates.map((s) => s.order).filter((o) => this.matches(o.symbol, filter));
    return windowed(list, filter.sinceUs, filter.limit).map(copyOrder);
  }

  openOrders(filter: ListFilter = {}, atUs?: number): PaperOrder[] {
    this.at(atUs);
    const list = [...this.resting].map((s) => s.order).filter((o) => this.matches(o.symbol, filter));
    return windowed(list, filter.sinceUs, filter.limit).map(copyOrder);
  }

  myTrades(filter: ListFilter = {}, atUs?: number): PaperTrade[] {
    this.at(atUs);
    const list = this.fills.filter((f) => this.matches(f.symbol, filter));
    return windowed(list, filter.sinceUs, filter.limit).map(copyTrade);
  }

  positions(symbols?: readonly string[], atUs?: number): PaperPosition[] {
    const t = this.at(atUs);
    const wanted = symbols !== undefined && symbols.length > 0 ? new Set(symbols) : null;
    const out: PaperPosition[] = [];
    for (const [symbol, p] of this.positionBySymbol) {
      if (wanted === null || wanted.has(symbol)) out.push(this.describePosition(symbol, p, t));
    }
    return out.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
  }

  leverageOf(symbol: string): number {
    return this.leverageBySymbol.get(symbol) ?? DEFAULT_LEVERAGE;
  }

  /** Leverage of the given contracts, or of every listed contract. */
  leverages(symbols?: readonly string[], atUs?: number): LeverageSetting[] {
    const t = this.at(atUs);
    const list =
      symbols !== undefined && symbols.length > 0
        ? symbols.map((s) => this.contractMarket(s, t).symbol)
        : this.data
            .markets(t)
            .filter((m) => m.contract)
            .map((m) => m.symbol);
    return list.map((symbol) => ({ symbol, leverage: this.leverageOf(symbol) }));
  }

  setLeverage(leverage: number, symbol: string, atUs?: number): SetLeverageOutcome {
    const t = this.at(atUs);
    const market = this.contractMarket(symbol, t);
    this.checkSymbol(market.symbol);
    const max = market.maxLeverage ?? DEFAULT_LEVERAGE;
    if (!Number.isInteger(leverage) || leverage < 1 || leverage > max) {
      fail('BadRequest', `leverage must be a whole number from 1 to ${max}`);
    }
    const previous = this.leverageOf(market.symbol);
    if (leverage === previous) return { symbol: market.symbol, leverage, previous, unchanged: true };
    const settle = this.settleOf(market);
    // Margin at the new leverage: the position's and the locks of the symbol's resting orders.
    const position = this.positionBySymbol.get(market.symbol);
    let extra = position === undefined ? 0 : Math.abs(position.size) * position.entryPrice * (1 / leverage - 1 / previous);
    const relocks: [OrderState, number][] = [];
    for (const state of this.resting) {
      if (state.market.symbol !== market.symbol || state.lock === undefined || state.margin === undefined) continue;
      const amount = tidy(state.margin.notional / leverage + state.margin.fee);
      extra += amount - state.lock.amount;
      relocks.push([state, amount]);
    }
    if (tidy(extra) > 0) this.require('future', settle, tidy(extra), t);
    for (const [state, amount] of relocks) {
      this.release(state);
      this.lock(state, 'future', settle, amount);
    }
    this.leverageBySymbol.set(market.symbol, leverage);
    this.symbols.add(market.symbol);
    return { symbol: market.symbol, leverage, previous, unchanged: false };
  }

  transfer(request: TransferRequest, atUs?: number): TransferRecord {
    const t = this.at(atUs);
    const from = this.walletId(request.from);
    const to = this.walletId(request.to);
    if (from === to) fail('BadRequest', 'a transfer needs two different wallets');
    const code = this.currency(request.code);
    if (to === 'future' && !MARGIN_CURRENCIES.includes(code)) {
      fail('BadRequest', `the futures wallet holds only ${MARGIN_CURRENCIES.join(' and ')}`);
    }
    if (!(request.amount > 0 && Number.isFinite(request.amount))) fail('BadRequest', 'transfer amount must be a positive number');
    const amount = snap(request.amount, TRANSFER_DECIMALS, 'floor');
    if (amount <= 0) fail('BadRequest', 'transfer amount is too small');
    this.require(from, code, amount, t);
    const id = this.nextId();
    this.post(from, 'transfer', code, -amount, id, t, to);
    this.post(to, 'transfer', code, amount, id, t, from);
    const record: TransferRecord = { id, code, amount, from, to, status: 'ok', tsUs: t };
    this.transferLog.push(record);
    dropOldest(this.transferLog);
    return { ...record };
  }

  transfers(filter: { sinceUs?: number; limit?: number } = {}, atUs?: number): TransferRecord[] {
    this.at(atUs);
    return windowed(this.transferLog, filter.sinceUs, filter.limit).map((r) => ({ ...r }));
  }

  ledger(filter: LedgerFilter = {}, atUs?: number): LedgerEntry[] {
    this.at(atUs);
    const list = this.entries.filter(
      (e) => (filter.code === undefined || e.code === filter.code) && (filter.wallet === undefined || e.wallet === filter.wallet),
    );
    return windowed(list, filter.sinceUs, filter.limit).map((e) => ({ ...e }));
  }

  private at(atUs?: number): number {
    const requested = atUs ?? this.data.nowUs();
    if (!Number.isFinite(requested)) fail('BadRequest', 'time must be a finite number of microseconds');
    const t = Math.max(Math.round(requested), this.lastUs);
    if (t > this.lastUs) this.advance(this.lastUs, t);
    this.lastUs = t;
    return t;
  }

  /**
   * Fills the resting orders the market reached between two calls and cancels those
   * whose market expired, as one sequence in time order. An expiry goes before a fill
   * at the same time, so an expired order's lock never weighs on a later fill and the
   * outcome does not depend on how often the account is read, as long as two reads are
   * at most FILL_LOOKBACK_US apart: a longer gap checks only its last FILL_LOOKBACK_US.
   */
  private advance(fromUs: number, toUs: number): void {
    if (this.resting.size === 0) return;
    const events: { tUs: number; state: OrderState; kind: 'expiry' | 'fill' | 'trigger' }[] = [];
    for (const state of this.resting) {
      const { order, market } = state;
      const expiryUs = market.expiryUs ?? Number.POSITIVE_INFINITY;
      if (expiryUs <= toUs) events.push({ tUs: expiryUs, state, kind: 'expiry' });
      const startUs = Math.max(fromUs, order.tsUs, toUs - FILL_LOOKBACK_US);
      const endUs = Math.min(toUs, expiryUs - 1);
      if (!(endUs > startUs)) continue;
      if (state.held) {
        const { triggerPrice = 0, triggerDirection = 'above' } = order;
        const tUs = this.firstSecond(market, startUs, endUs, (top) => (triggerDirection === 'above' ? top.maxBid >= triggerPrice : top.minAsk <= triggerPrice), (t) => this.reached(market, triggerDirection, triggerPrice, t));
        if (tUs !== null) events.push({ tUs, state, kind: 'trigger' });
        continue;
      }
      if (order.price === undefined) continue;
      const tUs = this.firstCross(order, market, startUs, endUs);
      if (tUs !== null) events.push({ tUs, state, kind: 'fill' });
    }
    events.sort(
      (a, b) =>
        a.tUs - b.tUs || Number(b.kind === 'expiry') - Number(a.kind === 'expiry') || compareIds(a.state.order.id, b.state.order.id),
    );
    for (const { tUs, state, kind } of events) {
      if (state.order.status !== 'open') continue;
      if (kind === 'expiry') this.close(state, 'canceled', tUs);
      else if (kind === 'fill') this.fillResting(state, tUs);
      else {
        this.fire(state, tUs);
        // A fired trigger changes the orders (a new resting limit, a canceled other leg, a changed
        // position): the rest of the span is replayed from that second, so it is counted again.
        this.advance(tUs - 1, toUs);
        return;
      }
    }
  }

  /**
   * First whole second after startUs, up to endUs, where `hit` holds. Whole minutes whose
   * book extremes rule it out (`may` is false) are skipped. The grid is fixed, so the
   * answer is the same however often the account is called.
   */
  private firstSecond(market: DemoMarket, startUs: number, endUs: number, may: (top: MinuteTop) => boolean, hit: (tUs: number) => boolean): number | null {
    let tUs = (Math.floor(startUs / CROSS_STEP_US) + 1) * CROSS_STEP_US;
    while (tUs <= endUs) {
      if (tUs % US_PER_MINUTE === 0 && tUs + US_PER_MINUTE - CROSS_STEP_US <= endUs && !may(this.data.minuteTop(market, tUs / US_PER_MINUTE))) {
        tUs += US_PER_MINUTE;
        continue;
      }
      if (hit(tUs)) return tUs;
      tUs += CROSS_STEP_US;
    }
    return null;
  }

  /**
   * First whole second after startUs, up to endUs, when the market reaches the order's
   * price. The grid is fixed, so a fill lands on the same second however often the
   * account is called. Whole minutes that cannot fill the order are skipped by their
   * cached book extremes.
   */
  private firstCross(order: PaperOrder, market: DemoMarket, startUs: number, endUs: number): number | null {
    const limit = order.price ?? 0;
    const buy = order.side === 'buy';
    let tUs = (Math.floor(startUs / CROSS_STEP_US) + 1) * CROSS_STEP_US;
    while (tUs <= endUs) {
      if (tUs % US_PER_MINUTE === 0 && tUs + US_PER_MINUTE - CROSS_STEP_US <= endUs) {
        const top = this.data.minuteTop(market, tUs / US_PER_MINUTE);
        if (buy ? top.minAsk > limit : top.maxBid < limit) {
          tUs += US_PER_MINUTE;
          continue;
        }
      }
      const best = this.data.bestPrices(market, tUs);
      if (buy ? best.ask <= limit : best.bid >= limit) return tUs;
      tUs += CROSS_STEP_US;
    }
    return null;
  }

  private fillResting(state: OrderState, tUs: number): void {
    const { order, market } = state;
    if (order.status !== 'open' || order.price === undefined) return;
    let amount = order.remaining;
    const size = this.positionBySymbol.get(market.symbol)?.size ?? 0;
    const direction = order.side === 'buy' ? 1 : -1;
    if (order.reduceOnly) {
      if (size === 0 || Math.sign(size) === direction) {
        this.close(state, 'canceled', tUs);
        return;
      }
      amount = Math.min(amount, Math.abs(size));
    }
    if (market.contract) {
      // The position may have changed since the order was placed: a fill that opens
      // exposure must still leave free collateral, counted without the order's own lock.
      const closing = size !== 0 && Math.sign(size) !== direction ? Math.min(amount, Math.abs(size)) : 0;
      if (tidy(amount - closing) > 0) {
        this.release(state);
        const fee = tidy(costOf(order.price, amount, market) * market.maker);
        const free = this.free('future', this.settleOf(market), tUs);
        if (free + this.fillEffect(market, direction * amount, order.price, fee, tUs) + 1e-9 < 0) {
          this.close(state, 'canceled', tUs);
          return;
        }
      }
    }
    this.fill(state, order.price, amount, tUs, 'maker');
    if (order.status === 'open') this.close(state, 'canceled', tUs);
  }

  private fill(state: OrderState, price: number, amount: number, tUs: number, role: 'taker' | 'maker'): void {
    const { order, market } = state;
    this.release(state);
    const cost = costOf(price, amount, market);
    const rate = role === 'taker' ? market.taker : market.maker;
    const fee = tidy(cost * rate);
    const id = this.nextId();
    let realizedPnl: number | undefined;
    if (market.contract) {
      const settle = this.settleOf(market);
      realizedPnl = this.applyPosition(market, order.side === 'buy' ? amount : -amount, price, tUs);
      if (realizedPnl !== 0) this.post('future', 'trade', settle, realizedPnl, id, tUs);
      if (fee > 0) this.post('future', 'fee', settle, -fee, id, tUs);
    } else {
      const buy = order.side === 'buy';
      this.post('spot', 'trade', buy ? market.quote : market.base, buy ? -cost : -amount, id, tUs);
      this.post('spot', 'trade', buy ? market.base : market.quote, buy ? amount : cost, id, tUs);
      if (fee > 0) this.post('spot', 'fee', market.quote, -fee, id, tUs);
    }
    order.filled = tidy(order.filled + amount);
    order.remaining = tidy(order.amount - order.filled);
    order.cost = tidy(order.cost + cost);
    order.average = tidy(order.cost / order.filled);
    order.fee.cost = tidy(order.fee.cost + fee);
    order.lastTradeTsUs = tUs;
    order.lastUpdateTsUs = tUs;
    if (order.remaining <= 0) {
      order.remaining = 0;
      order.status = 'closed';
      this.resting.delete(state);
      this.closedStates.add(state);
    }
    const trade: PaperTrade = {
      id,
      orderId: order.id,
      symbol: order.symbol,
      side: order.side,
      type: order.type,
      takerOrMaker: role,
      price,
      amount,
      cost,
      fee: { cost: fee, currency: order.fee.currency, rate },
      tsUs: tUs,
    };
    if (realizedPnl !== undefined) trade.realizedPnl = realizedPnl;
    this.fills.push(trade);
    dropOldest(this.fills);
    this.pruneOrders();
    if (order.status === 'closed') this.attachLegs(state, tUs);
  }

  /** Applies a signed fill to the position; returns the realized PnL. */
  private applyPosition(market: DemoMarket, delta: number, price: number, tUs: number): number {
    const known = this.positionBySymbol.get(market.symbol);
    const next = nextPosition(known?.size ?? 0, known?.entryPrice ?? 0, delta, price);
    if (next.size === 0) this.positionBySymbol.delete(market.symbol);
    else this.positionBySymbol.set(market.symbol, { market, size: next.size, entryPrice: next.entryPrice, updatedUs: tUs });
    return next.realized;
  }

  /**
   * How a contract fill would change the free collateral of its settle currency: the PnL
   * it realizes less its fee, plus the change in unrealized loss at the mark price and in
   * the margin the position holds. Mirrors fill() and free().
   */
  private fillEffect(market: DemoMarket, delta: number, price: number, fee: number, tUs: number): number {
    const known = this.positionBySymbol.get(market.symbol);
    const size = known?.size ?? 0;
    const entry = known?.entryPrice ?? 0;
    const next = nextPosition(size, entry, delta, price);
    const mark = this.data.priceAt(market, tUs);
    const lossChange = Math.min(0, next.size * (mark - next.entryPrice)) - Math.min(0, size * (mark - entry));
    const marginChange = (Math.abs(next.size) * next.entryPrice - Math.abs(size) * entry) / this.leverageOf(market.symbol);
    return tidy(next.realized - fee + lossChange - marginChange);
  }

  private describePosition(symbol: string, p: PositionState, tUs: number): PaperPosition {
    const { market } = p;
    const leverage = this.leverageOf(symbol);
    const markPrice = this.data.priceAt(market, tUs);
    const contracts = Math.abs(p.size);
    const unrealizedPnl = p.size * (markPrice - p.entryPrice);
    const initialMargin = (contracts * p.entryPrice) / leverage;
    const notional = contracts * markPrice;
    const long = p.size > 0;
    const liquidation = long
      ? p.entryPrice * (1 - 1 / leverage + MAINTENANCE_MARGIN_RATE)
      : p.entryPrice * (1 + 1 / leverage - MAINTENANCE_MARGIN_RATE);
    return {
      symbol,
      side: long ? 'long' : 'short',
      contracts: tidy(contracts),
      contractSize: 1,
      entryPrice: snap(p.entryPrice, market.priceDecimals),
      markPrice,
      notional: tidy(notional),
      leverage,
      initialMargin: tidy(initialMargin),
      maintenanceMargin: tidy(notional * MAINTENANCE_MARGIN_RATE),
      unrealizedPnl: tidy(unrealizedPnl),
      liquidationPrice: snap(Math.max(0, liquidation), market.priceDecimals),
      marginMode: 'cross',
      percentage: initialMargin > 0 ? tidy((unrealizedPnl / initialMargin) * 100) : 0,
      tsUs: tUs,
    };
  }

  private post(
    wallet: WalletId,
    type: LedgerType,
    code: string,
    signed: number,
    referenceId: string,
    tUs: number,
    referenceWallet?: WalletId,
  ): LedgerEntry {
    const h = this.holding(wallet, code);
    const before = h.total;
    h.total = tidy(before + signed);
    const entry: LedgerEntry = {
      id: this.nextId(),
      tsUs: tUs,
      wallet,
      type,
      direction: signed >= 0 ? 'in' : 'out',
      code,
      amount: tidy(Math.abs(signed)),
      before,
      after: h.total,
      referenceId,
    };
    if (referenceWallet !== undefined) entry.referenceWallet = referenceWallet;
    this.entries.push(entry);
    dropOldest(this.entries);
    return { ...entry };
  }

  private remember(state: OrderState): void {
    this.orderStates.push(state);
    this.orderById.set(state.order.id, state);
    this.contractBySymbol.set(state.market.symbol, state.market.contract);
    if (state.order.status === 'open') this.resting.add(state);
    else this.closedStates.add(state);
    this.symbols.add(state.market.symbol);
    this.pruneOrders();
  }

  /** Drops the orders that closed first once more than MAX_HISTORY are closed; open orders always stay. */
  private pruneOrders(): void {
    for (const state of this.closedStates) {
      if (this.closedStates.size <= MAX_HISTORY) return;
      this.closedStates.delete(state);
      this.orderById.delete(state.order.id);
      const i = this.orderStates.indexOf(state);
      if (i >= 0) this.orderStates.splice(i, 1);
    }
  }

  /** Refuses a new symbol once the account uses MAX_SYMBOLS, so its per-symbol state stays bounded. */
  private checkSymbol(symbol: string): void {
    if (this.symbols.size >= MAX_SYMBOLS && !this.symbols.has(symbol)) {
      fail('BadRequest', `an account can trade at most ${MAX_SYMBOLS} symbols`);
    }
  }

  private close(state: OrderState, status: 'closed' | 'canceled', tUs: number): void {
    this.release(state);
    this.resting.delete(state);
    this.closedStates.add(state);
    state.order.status = status;
    state.order.lastUpdateTsUs = tUs;
    delete state.held;
    this.pruneOrders();
    // A partly filled entry that closes keeps its take profit and stop loss for what filled.
    this.attachLegs(state, tUs);
  }

  private lock(state: OrderState, wallet: WalletId, code: string, amount: number): void {
    const h = this.holding(wallet, code);
    h.used = tidy(h.used + amount);
    state.lock = { wallet, code, amount };
  }

  private release(state: OrderState): void {
    const { lock } = state;
    if (lock === undefined) return;
    const h = this.holding(lock.wallet, lock.code);
    h.used = Math.max(0, tidy(h.used - lock.amount));
    delete state.lock;
  }

  private require(wallet: WalletId, code: string, need: number, tUs: number): void {
    const free = this.free(wallet, code, tUs);
    if (free + 1e-9 < need) fail('InsufficientFunds', `not enough ${code} in the ${wallet} wallet: needs ${need}, has ${free}`);
  }

  private free(wallet: WalletId, code: string, tUs: number): number {
    const h = this.walletMap(wallet).get(code);
    let free = h === undefined ? 0 : h.total - h.used;
    if (wallet === 'future') free += this.unrealizedLoss(code, tUs) - this.positionMargin(code);
    return tidy(free);
  }

  private positionMargin(code: string): number {
    let sum = 0;
    for (const [symbol, p] of this.positionBySymbol) {
      if (p.market.settle === code) sum += (Math.abs(p.size) * p.entryPrice) / this.leverageOf(symbol);
    }
    return sum;
  }

  /** Sum of losing positions' PnL in one settle currency (zero or negative). */
  private unrealizedLoss(code: string, tUs: number): number {
    let sum = 0;
    for (const p of this.positionBySymbol.values()) {
      if (p.market.settle !== code) continue;
      const pnl = p.size * (this.data.priceAt(p.market, tUs) - p.entryPrice);
      if (pnl < 0) sum += pnl;
    }
    return sum;
  }

  private matches(symbol: string, filter: ListFilter): boolean {
    if (filter.symbol !== undefined && symbol !== filter.symbol) return false;
    if (filter.scope === undefined) return true;
    const contract = this.contractBySymbol.get(symbol) ?? false;
    return filter.scope === 'derivatives' ? contract : !contract;
  }

  private walletMap(wallet: WalletId): Map<string, Holding> {
    let map = this.holdings.get(wallet);
    if (map === undefined) {
      map = new Map();
      this.holdings.set(wallet, map);
    }
    return map;
  }

  private holding(wallet: WalletId, code: string): Holding {
    const map = this.walletMap(wallet);
    let h = map.get(code);
    if (h === undefined) {
      h = { total: 0, used: 0 };
      map.set(code, h);
    }
    return h;
  }

  private walletId(value: string): WalletId {
    if (!isWalletId(value)) fail('BadRequest', `unknown wallet ${String(value)}`);
    return value;
  }

  private currency(value: string): string {
    const code = String(value).trim().toUpperCase();
    if (!CURRENCY_CODE.test(code)) fail('BadRequest', 'currency code must be 1 to 20 letters or digits');
    return code;
  }

  private settleOf(market: DemoMarket): string {
    const { settle } = market;
    if (settle === undefined || !MARGIN_CURRENCIES.includes(settle)) {
      fail('NotSupported', `paper trading settles contracts only in ${MARGIN_CURRENCIES.join(' and ')}`);
    }
    return settle;
  }

  private contractMarket(symbol: string, tUs: number): DemoMarket {
    const market = this.data.market(symbol, tUs);
    if (!market.contract) fail('BadRequest', `${market.symbol} is not a contract market`);
    return market;
  }
}
