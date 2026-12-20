import type { Balances, MarketInfo, Ticker } from '@profitmaker/types/contract';
import { ASSUMED_TAKER_FEE, formatDecimal, isStep, maxBuyAmount, product, roundToStep, withFee } from '../../trading/orderMath';
import type { OrderType } from './config';

export type Side = 'buy' | 'sell';

/** The trading rules of the instrument (`market.info`), with unusable values as null. */
export interface Rules {
  base: string;
  quote: string;
  /** The margin currency of a derivatives market. */
  settle: string | null;
  active: boolean;
  /** Swaps and futures: amounts are contracts. */
  contract: boolean;
  /** An inverse contract (settled in the base currency): a contract is worth a fixed quote amount. */
  inverse: boolean;
  contractSize: number | null;
  priceStep: number | null;
  amountStep: number | null;
  minAmount: number | null;
  maxAmount: number | null;
  minCost: number | null;
  minPrice: number | null;
  maxPrice: number | null;
}

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

export function rulesOf(i: MarketInfo): Rules {
  return {
    base: i.base,
    quote: i.quote,
    settle: i.settle ?? null,
    active: i.active,
    contract: i.contract,
    inverse: i.contract && (i.linear === false || (!!i.settle && i.settle === i.base)),
    contractSize: positive(i.contract_size),
    priceStep: positive(i.price_step),
    amountStep: positive(i.amount_step),
    minAmount: positive(i.min_amount),
    maxAmount: positive(i.max_amount),
    minCost: positive(i.min_cost),
    minPrice: positive(i.min_price),
    maxPrice: positive(i.max_price),
  };
}

/** What an amount counts: the base currency, or contracts on a derivatives market. */
export const amountUnit = (r: Rules): string => (r.contract ? 'contracts' : r.base);

/** A number for a message: plain notation, "0" for zero. */
export const fmt = (n: number | null | undefined): string => formatDecimal(n) || '0';

/** The price of the last trade, else the middle of the best bid and ask; null when the ticker has neither. */
export function livePrice(t: Ticker | null): number | null {
  if (!t) return null;
  if (t.last !== null && t.last > 0) return t.last;
  if (t.bid !== null && t.ask !== null && t.bid > 0 && t.ask > 0) return (t.bid + t.ask) / 2;
  return null;
}

/** Free money for the instrument. Null: unknown (not read yet, or the exchange did not say). */
export interface Funds {
  /** Quote currency on spot (a buy spends it), the margin currency on derivatives. */
  quote: number | null;
  /** Base currency on spot (a sell spends it); null on derivatives. */
  base: number | null;
  /** The currency `quote` is in. */
  quoteCurrency: string;
}

export function fundsOf(b: Balances | null, r: Rules): Funds {
  const quoteCurrency = r.contract ? (r.settle ?? r.quote) : r.quote;
  if (!b) return { quote: null, base: null, quoteCurrency };
  // The answer lists non-zero balances only: a currency it leaves out is zero.
  const free = (c: string) => {
    const row = b.balances.find((x) => x.currency === c);
    return row ? row.free : 0;
  };
  return { quote: free(quoteCurrency), base: r.contract ? null : free(r.base), quoteCurrency };
}

/** What the form holds; numbers are undefined while nothing parseable is typed. */
export interface OrderDraft {
  type: OrderType;
  amount: number | undefined;
  price: number | undefined;
}

export type Field = 'amount' | 'price';
export interface FormError {
  field: Field | 'form';
  message: string;
}

/** The price an order is valued at: the limit price typed, or the live price for a market order. */
export function priceOf(d: OrderDraft, live: number | null): number | null {
  if (d.type === 'limit') return d.price !== undefined && d.price > 0 ? d.price : null;
  return live;
}

/**
 * The quote value of an amount at a price: amount times price on spot; on a
 * linear contract times the contract size too; an inverse contract is worth
 * its size in quote whatever the price. Null when a contract's size is unknown.
 */
export function valueOf(amount: number, price: number, r: Rules): number | null {
  if (!r.contract) return product(amount, price);
  if (r.contractSize === null) return null;
  return r.inverse ? product(amount, r.contractSize) : product(product(amount, r.contractSize), price);
}

/** The amount as it will be sent: floored onto the lot grid. Throws a RangeError when it cannot be. */
export function sentAmount(amount: number, r: Rules): number {
  return isStep(r.amountStep) ? roundToStep(amount, r.amountStep, 'floor') : amount;
}

/**
 * Errors of the form that do not depend on the side. The amount is checked as
 * it will be sent (floored onto the lot grid), so an amount that rounds under
 * the minimum is caught here and not by the exchange.
 */
export function validate(d: OrderDraft, r: Rules, live: number | null): FormError[] {
  const errors: FormError[] = [];
  const unit = amountUnit(r);
  if (!r.active) errors.push({ field: 'form', message: 'The exchange does not trade this market now' });
  let amount: number | null = null;
  if (d.amount === undefined || !(d.amount > 0)) errors.push({ field: 'amount', message: 'Enter an amount' });
  else {
    try {
      amount = sentAmount(d.amount, r);
    } catch (err) {
      errors.push({ field: 'amount', message: err instanceof Error ? err.message : String(err) });
    }
    if (amount === 0) errors.push({ field: 'amount', message: `Less than one lot (${fmt(r.amountStep)} ${unit})` });
    else if (amount !== null && r.minAmount !== null && amount < r.minAmount) errors.push({ field: 'amount', message: `Minimum amount is ${fmt(r.minAmount)} ${unit}` });
    if (amount !== null && r.maxAmount !== null && amount > r.maxAmount) errors.push({ field: 'amount', message: `Maximum amount is ${fmt(r.maxAmount)} ${unit}` });
  }
  if (d.type === 'limit') {
    if (d.price === undefined || !(d.price > 0)) errors.push({ field: 'price', message: 'Enter a limit price' });
    else if (r.minPrice !== null && d.price < r.minPrice) errors.push({ field: 'price', message: `Minimum price is ${fmt(r.minPrice)} ${r.quote}` });
    else if (r.maxPrice !== null && d.price > r.maxPrice) errors.push({ field: 'price', message: `Maximum price is ${fmt(r.maxPrice)} ${r.quote}` });
  } else if (live === null) errors.push({ field: 'form', message: 'No live price yet: a market order cannot be valued' });
  const price = priceOf(d, live);
  if (amount && price && r.minCost !== null && !errors.some((e) => e.field === 'amount')) {
    const value = valueOf(amount, price, r);
    if (value !== null && value < r.minCost) errors.push({ field: 'amount', message: `Order value ${fmt(value)} ${r.quote} is below the ${fmt(r.minCost)} ${r.quote} minimum` });
  }
  return errors;
}

/**
 * Whether the account can pay for one side, on spot (derivatives margin is
 * the exchange's to check). `block`: the balance does not cover the order
 * itself, so the exchange would refuse it. `warn`: it covers the order but
 * not the fee at the assumed rate, which the venue's real rate (or a fee
 * taken in another currency) may still cover.
 */
export function fundsCheck(side: Side, d: OrderDraft, r: Rules, live: number | null, funds: Funds, feeRate = ASSUMED_TAKER_FEE): { level: 'block' | 'warn'; message: string } | null {
  if (r.contract || d.amount === undefined || !(d.amount > 0)) return null;
  let amount: number;
  try {
    amount = sentAmount(d.amount, r);
  } catch {
    return null;
  }
  const price = priceOf(d, live);
  if (side === 'sell') {
    if (funds.base === null || amount <= funds.base) return null;
    return { level: 'block', message: `Not enough ${r.base}: the sell needs ${fmt(amount)}, ${fmt(funds.base)} available` };
  }
  if (funds.quote === null || !price) return null;
  const value = product(amount, price);
  if (value > funds.quote) return { level: 'block', message: `Not enough ${r.quote}: the buy needs ${fmt(value)}, ${fmt(funds.quote)} available` };
  const need = withFee(value, feeRate);
  if (need > funds.quote) return { level: 'warn', message: `With a ${fmt(feeRate * 100)}% fee the buy needs ${fmt(need)} ${r.quote}, ${fmt(funds.quote)} available` };
  return null;
}

export interface Estimate {
  /** Quote value of the order. */
  value: number | null;
  /** Fee at the assumed taker rate, in quote. */
  fee: number | null;
  /** The largest amount the free balance buys (at the limit price, else the live one) or sells (spot). */
  maxBuy: number | null;
  maxSell: number | null;
}

export function estimate(d: OrderDraft, r: Rules, live: number | null, funds: Funds, feeRate = ASSUMED_TAKER_FEE): Estimate {
  const price = priceOf(d, live);
  const value = d.amount !== undefined && d.amount > 0 && price ? valueOf(d.amount, price, r) : null;
  const cap = (x: number) => (r.maxAmount !== null ? Math.min(x, r.maxAmount) : x);
  let maxBuy: number | null = null;
  let maxSell: number | null = null;
  try {
    // Before a limit price is typed, the largest buy is shown at the live price.
    const buyAt = price ?? live;
    if (!r.contract && funds.quote !== null && buyAt) maxBuy = cap(maxBuyAmount(funds.quote, buyAt, feeRate, r.amountStep));
    if (!r.contract && funds.base !== null) maxSell = cap(sentAmount(funds.base, r));
  } catch {
    // A balance too large to put on the grid: no maximum shown.
  }
  return { value, fee: value !== null ? Number((value * feeRate).toFixed(8)) : null, maxBuy, maxSell };
}

/** The order to send for one side, on the exchange's grid; or why it cannot go. */
export function prepare(side: Side, d: OrderDraft, r: Rules, live: number | null): { amount: number; price?: number } | { error: string } {
  try {
    if (d.amount === undefined || !(d.amount > 0)) return { error: 'Enter an amount' };
    const amount = sentAmount(d.amount, r);
    const unit = amountUnit(r);
    if (!(amount > 0)) return { error: `${fmt(d.amount)} ${unit} is less than one lot (${fmt(r.amountStep)})` };
    if (r.minAmount !== null && amount < r.minAmount) return { error: `${fmt(amount)} ${unit} is below the ${fmt(r.minAmount)} minimum` };
    let price: number | undefined;
    if (d.type === 'limit') {
      if (d.price === undefined || !(d.price > 0)) return { error: 'Enter a limit price' };
      // Never bid higher or ask lower than typed.
      price = isStep(r.priceStep) ? roundToStep(d.price, r.priceStep, side === 'buy' ? 'floor' : 'ceil') : d.price;
    }
    const at = price ?? live;
    if (at && r.minCost !== null) {
      const value = valueOf(amount, at, r);
      if (value !== null && value < r.minCost) return { error: `Order value ${fmt(value)} ${r.quote} is below the ${fmt(r.minCost)} ${r.quote} minimum` };
    }
    return price === undefined ? { amount } : { amount, price };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
