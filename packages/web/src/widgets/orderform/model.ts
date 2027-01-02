import type { Balances, MarginLoan, MarginMode, MarketInfo, Ticker } from '@profitmaker/types/contract';
import { ASSUMED_TAKER_FEE, formatDecimal, isStep, maxBuyAmount, product, roundToStep, withFee } from '../../trading/orderMath';
import { leverageTerms } from '../../trading/leverage';
import type { OrderType } from './config';

export type Side = 'buy' | 'sell';

/** Display labels for margin modes (contract 1.34.0). */
export const MARGIN_MODE_LABELS: Readonly<Record<MarginMode, string>> = {
  cross: 'Cross',
  isolated: 'Isolated',
};

/** Loan choices for margin orders, in display order (contract 1.34.0). */
export const MARGIN_LOAN_OPTIONS: readonly { id: MarginLoan; label: string }[] = [
  { id: 'none', label: 'No loan' },
  { id: 'borrow', label: 'Borrow what is missing' },
  { id: 'repay', label: 'Repay debt' },
];

/** Display labels for margin loan choices (contract 1.34.0). */
export const MARGIN_LOAN_LABELS: Readonly<Record<MarginLoan, string>> = {
  none: 'No loan',
  borrow: 'Borrow what is missing',
  repay: 'Repay debt',
};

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
  /** The exchange keeps trigger (stop) orders itself (market.info trigger_orders, contract 1.9.0). */
  nativeTrigger: boolean;
  /** The exchange attaches a take profit and a stop loss to an entry (market.info attached_tp_sl). */
  nativeAttached: boolean;
  /** The kind of contract where each order names its leverage (market.info order_leverage), or null. */
  orderLeverage: 'swap' | 'future' | null;
  /** Margin modes the exchange accepts on margin orders (market.info margin_modes, contract 1.34.0). */
  marginModes: readonly MarginMode[];
  /** Loan choices the exchange accepts on margin orders (market.info margin_loans, contract 1.34.0). */
  marginLoans: readonly MarginLoan[];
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
    nativeTrigger: i.trigger_orders === true,
    nativeAttached: i.attached_tp_sl === true,
    orderLeverage: leverageTerms(i),
    marginModes: i.margin_modes ?? [],
    marginLoans: i.margin_loans ?? [],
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
  /** Quote currency on spot/margin (a buy spends it), the margin currency on derivatives. */
  quote: number | null;
  /** Base currency on spot/margin (a sell spends it); null on derivatives. */
  base: number | null;
  /** The currency `quote` is in. */
  quoteCurrency: string;
  /** Borrowed principal of the quote currency on a margin wallet, when reported. */
  quoteBorrowed?: number | null;
  /** Unpaid interest on borrowed quote currency on a margin wallet, when reported. */
  quoteInterest?: number | null;
  /** Borrowed principal of the base currency on a margin wallet, when reported. */
  baseBorrowed?: number | null;
  /** Unpaid interest on borrowed base currency on a margin wallet, when reported. */
  baseInterest?: number | null;
}

export function fundsOf(b: Balances | null, r: Rules): Funds {
  const quoteCurrency = r.contract ? (r.settle ?? r.quote) : r.quote;
  if (!b) return { quote: null, base: null, quoteCurrency };
  const rowOf = (c: string) => b.balances.find((x) => x.currency === c);
  // The answer lists non-zero balances only: a currency it leaves out is zero.
  const free = (c: string) => {
    const row = rowOf(c);
    return row ? row.free : 0;
  };
  const out: Funds = { quote: free(quoteCurrency), base: r.contract ? null : free(r.base), quoteCurrency };
  const hasMarginFields = b.wallet === 'isolated' || b.balances.some((x) => x.borrowed !== undefined || x.interest !== undefined);
  if (hasMarginFields && !r.contract) {
    const qRow = rowOf(quoteCurrency);
    const bRow = rowOf(r.base);
    // Keep explicit null when the exchange did not report the value; omitted rows are zero.
    const marginDebt = (row: Balances['balances'][number] | undefined, key: 'borrowed' | 'interest'): number | null => {
      if (!row) return 0;
      return row[key] === undefined ? 0 : row[key];
    };
    out.quoteBorrowed = marginDebt(qRow, 'borrowed');
    out.quoteInterest = marginDebt(qRow, 'interest');
    out.baseBorrowed = marginDebt(bRow, 'borrowed');
    out.baseInterest = marginDebt(bRow, 'interest');
  }
  return out;
}

/** What the form holds; numbers are undefined while nothing parseable is typed. */
export interface OrderDraft {
  type: OrderType;
  amount: number | undefined;
  price: number | undefined;
}

export type Field = 'amount' | 'price' | 'leverage';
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
  if (r.inverse) return product(amount, r.contractSize);
  // One rounding of the whole product: rounding amount times size first loses digits (0.123456 × 0.001).
  const v = amount * r.contractSize * price;
  return Number.isFinite(v) && v > 0 ? Number(v.toFixed(8)) : 0;
}

/** The amount as it will be sent: floored onto the lot grid. Throws a RangeError when it cannot be. */
export function sentAmount(amount: number, r: Rules): number {
  return isStep(r.amountStep) ? roundToStep(amount, r.amountStep, 'floor') : amount;
}

/** A limit price as it will be sent for a side: a buy down, a sell up onto the tick grid (never bid higher or ask lower than typed). Throws a RangeError when it cannot be. */
export function sentPrice(price: number, side: Side, r: Rules): number {
  return isStep(r.priceStep) ? roundToStep(price, r.priceStep, side === 'buy' ? 'floor' : 'ceil') : price;
}

/**
 * Errors of the form that do not depend on the side. The amount is checked as
 * it will be sent (floored onto the lot grid), so an amount that rounds under
 * the minimum is caught here and not by the exchange. The minimum value is
 * checked at the highest price either side can go out at (a sell's, rounded
 * up): what fails there fails both ways; a buy that rounds under it is caught
 * by `sideCheck`.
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
    // The price limits apply to the price as it goes out for a side (`prepare`), not as typed.
    if (d.price === undefined || !(d.price > 0)) errors.push({ field: 'price', message: 'Enter a limit price' });
  } else if (live === null) errors.push({ field: 'form', message: 'No live price yet: a market order cannot be valued' });
  let price = priceOf(d, live);
  if (price !== null && d.type === 'limit') {
    try {
      price = sentPrice(price, 'sell', r);
    } catch {
      // Keep the typed price: the grid error shows when the order is prepared.
    }
  }
  if (amount && price && r.minCost !== null && !errors.some((e) => e.field === 'amount')) {
    const value = valueOf(amount, price, r);
    if (value !== null && value < r.minCost) errors.push({ field: 'amount', message: `Order value ${fmt(value)} ${r.quote} is below the ${fmt(r.minCost)} ${r.quote} minimum` });
  }
  return errors;
}

export interface SideIssue {
  level: 'block' | 'warn';
  message: string;
}

/**
 * Whether the account can pay for one side of an order as it will be sent, on
 * spot (derivatives margin is the exchange's to check). `block`: the balance
 * does not cover the order itself, so the exchange would refuse it. `warn`:
 * it covers the order but not the fee at the assumed rate, which the venue's
 * real rate (or a fee taken in another currency) may still cover.
 */
export function fundsCheck(
  side: Side,
  order: { amount: number; price?: number },
  r: Rules,
  live: number | null,
  funds: Funds,
  feeRate = ASSUMED_TAKER_FEE,
  loan?: MarginLoan,
): SideIssue | null {
  if (r.contract || loan === 'borrow') return null;
  const amount = order.amount;
  const price = order.price ?? live;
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
  // Valued as it will be sent: the amount floored onto the lot grid.
  let amount: number | null = null;
  try {
    amount = d.amount !== undefined && d.amount > 0 ? sentAmount(d.amount, r) : null;
  } catch {
    amount = null;
  }
  const value = amount && price ? valueOf(amount, price, r) : null;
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

/** What a percentage of the balance is taken of: the quote currency (the size of a buy) or the base (the size of a sell) (#536). */
export type ShareOf = 'quote' | 'base';

/** The amount a percentage sizes to, and whether sizing over all accounts was capped by the selected account. */
export interface ShareAmount {
  /** The amount on the lot grid, never above the exchange maximum. */
  amount: number;
  /** True when the sum over the connected accounts was capped by what the selected account has free. */
  capped: boolean;
}

/**
 * The amount a share of the free balance sizes to, on the lot grid (#536): the
 * quote share divided by the price with the fee left out the way maxBuyAmount
 * leaves it, or the base share as it is; always floored onto the lot grid and
 * capped by the exchange maximum. `total` is the free balance of that currency
 * over the connected accounts when sizing over all of them; the result is then
 * capped by what the selected account has free, and `capped` says so. Returns
 * the reason when there is no amount: an unusable share, an unknown balance or
 * price, or an amount under one lot or the exchange minimum. Never fills 0 or
 * a guess.
 */
export function amountForShare(input: {
  /** A whole percentage from 1 to 100. */
  share: number;
  of: ShareOf;
  rules: Rules;
  /** The price a quote share is valued at: the limit price typed, else the live price. */
  price: number | null;
  funds: Funds;
  /** The free balance of that currency over the connected accounts, or null for this account only. */
  total?: number | null;
  feeRate?: number;
}): ShareAmount | { error: string } {
  const { share, of, rules: r, price, funds, feeRate = ASSUMED_TAKER_FEE } = input;
  const total = input.total ?? null;
  const unit = amountUnit(r);
  if (!Number.isInteger(share) || share < 1 || share > 100) return { error: 'Enter a whole percentage from 1 to 100' };
  if (r.contract) return { error: 'Percentage sizing is for spot markets' };
  // The exchange maximum caps the amount; a maximum need not sit on the lot grid
  // (market.ts), so the capped result is floored back onto it.
  const cap = (x: number) => {
    if (r.maxAmount === null) return x;
    const m = Math.min(x, r.maxAmount);
    return isStep(r.amountStep) ? roundToStep(m, r.amountStep, 'floor') : m;
  };
  let amount: number;
  let capped = false;
  if (of === 'quote') {
    if (funds.quote === null) return { error: `The ${funds.quoteCurrency} balance is unknown` };
    if (price === null || !(price > 0)) return { error: 'No price yet: the percentage cannot be valued' };
    try {
      // The share of the quote balance buys at the price, fee left out the way maxBuyAmount leaves it.
      amount = cap(maxBuyAmount((share / 100) * (total ?? funds.quote), price, feeRate, r.amountStep));
      if (total !== null) {
        const sel = cap(maxBuyAmount(funds.quote, price, feeRate, r.amountStep));
        if (amount > sel) {
          amount = sel;
          capped = true;
        }
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  } else {
    if (funds.base === null) return { error: `The ${r.base} balance is unknown` };
    try {
      amount = cap(sentAmount((share / 100) * (total ?? funds.base), r));
      if (total !== null) {
        const sel = cap(sentAmount(funds.base, r));
        if (amount > sel) {
          amount = sel;
          capped = true;
        }
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
  if (!(amount > 0)) return { error: `Less than one lot (${fmt(r.amountStep)} ${unit})` };
  if (r.minAmount !== null && amount < r.minAmount) return { error: `${fmt(amount)} ${unit} is below the ${fmt(r.minAmount)} minimum` };
  return { amount, capped };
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
      price = sentPrice(d.price, side, r);
      // Rounding can leave no price at all, or move it past a limit the typed one met.
      if (!(price > 0)) return { error: `${fmt(d.price)} ${r.quote} rounds to 0 at the tick ${fmt(r.priceStep)}` };
      const as = side === 'buy' ? 'The buy price' : 'The sell price';
      if (r.minPrice !== null && price < r.minPrice) return { error: `${as} ${fmt(price)} ${r.quote} is below the ${fmt(r.minPrice)} minimum` };
      if (r.maxPrice !== null && price > r.maxPrice) return { error: `${as} ${fmt(price)} ${r.quote} is above the ${fmt(r.maxPrice)} maximum` };
    }
    const at = price ?? live;
    if (at !== null && r.minCost !== null) {
      const value = valueOf(amount, at, r);
      if (value !== null && value < r.minCost) return { error: `Order value ${fmt(value)} ${r.quote} is below the ${fmt(r.minCost)} ${r.quote} minimum` };
    }
    return price === undefined ? { amount } : { amount, price };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Whether one side can go out as the form stands: the order as it will be sent, then the funds for it. */
export function sideCheck(
  side: Side,
  d: OrderDraft,
  r: Rules,
  live: number | null,
  funds: Funds,
  feeRate = ASSUMED_TAKER_FEE,
  loan?: MarginLoan,
): SideIssue | null {
  const p = prepare(side, d, r, live);
  if ('error' in p) return { level: 'block', message: p.error };
  return fundsCheck(side, p, r, live, funds, feeRate, loan);
}

/** Borrowed amount above free balance per side for a `loan: "borrow"` margin order. */
export interface BorrowEstimate {
  /** Additional quote currency a buy would borrow (cost minus free quote), or null when covered / unknown. */
  buy: { amount: number; currency: string } | null;
  /** Additional base currency a sell would borrow (amount minus free base), or null when covered / unknown. */
  sell: { amount: number; currency: string } | null;
  /** True for market orders, where the execution price and borrowed amount are estimates. */
  estimated: boolean;
}

/**
 * How much a `loan: "borrow"` margin order would borrow above the free
 * balance, per side. A buy borrows cost minus free quote (at the rounded limit
 * price, or the live price for a market order); a sell borrows amount minus
 * free base.
 */
export function borrowEstimate(d: OrderDraft, r: Rules, live: number | null, funds: Funds): BorrowEstimate {
  const estimated = d.type === 'market';
  let amount: number | null = null;
  try {
    amount = d.amount !== undefined && d.amount > 0 ? sentAmount(d.amount, r) : null;
  } catch {
    amount = null;
  }
  if (!amount) return { buy: null, sell: null, estimated };

  let buy: { amount: number; currency: string } | null = null;
  let buyPrice = priceOf(d, live);
  if (buyPrice !== null && d.type === 'limit') {
    try {
      buyPrice = sentPrice(buyPrice, 'buy', r);
    } catch {
      // Keep the typed price when rounding fails.
    }
  }
  if (buyPrice !== null && buyPrice > 0 && funds.quote !== null) {
    const cost = product(amount, buyPrice);
    const missing = Number((cost - funds.quote).toFixed(8));
    if (missing > 0) buy = { amount: missing, currency: r.quote };
  }

  let sell: { amount: number; currency: string } | null = null;
  if (funds.base !== null) {
    const missing = Number((amount - funds.base).toFixed(8));
    if (missing > 0) sell = { amount: missing, currency: r.base };
  }

  return { buy, sell, estimated };
}
