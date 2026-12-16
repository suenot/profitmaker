import type { OrderFormData, AdvancedOrderOptions } from '../types/orders';
/**
 * Money math for order entry.
 *
 * Every price/amount in this app is a JS `number` (IEEE-754 double), which
 * cannot represent decimal fractions exactly — `0.1 + 0.2 === 0.30000000000000004`.
 * Exchanges require order sizes to land exactly on their lot grid and prices on
 * their tick grid; a value carrying binary-float noise is either rejected or
 * silently truncated by the venue. Everything here therefore does its
 * arithmetic on integers and is deliberately free of side effects so it can be
 * tested directly.
 */

/**
 * Largest number of decimals we are willing to scale by. 1e15 is the last power
 * of ten below Number.MAX_SAFE_INTEGER, so capping at 12 leaves headroom for the
 * integer part of realistic prices. A 6-figure price scaled by 1e12 is ~1e17, so
 * `roundToStep` also lowers the scale to what the value's size allows.
 */
const MAX_DECIMALS = 12;

/**
 * Number of decimal places in `n`, including exponential notation
 * (`1e-8` -> 8). Returns 0 for integers and non-finite input.
 */
export function decimalPlaces(n: number): number {
  if (!Number.isFinite(n)) return 0;

  const s = String(Math.abs(n));

  // Exponential form, e.g. "1e-8" or "1.25e-7".
  const eIndex = s.indexOf('e');
  if (eIndex !== -1) {
    const mantissa = s.slice(0, eIndex);
    const exponent = Number(s.slice(eIndex + 1));
    const mantissaDecimals = (mantissa.split('.')[1] || '').length;
    return Math.max(0, mantissaDecimals - exponent);
  }

  return (s.split('.')[1] || '').length;
}

export type RoundingMode = 'floor' | 'ceil' | 'nearest';

/**
 * Snap `value` onto the grid defined by `step`.
 *
 * `floor` never returns more than `value` — the correct default for order
 * amounts, since rounding a size UP would trade more than the user asked for.
 * For limit prices the conservative direction depends on side: `floor` for a
 * buy (never bid higher than intended), `ceil` for a sell (never ask lower).
 *
 * Values of zero or less collapse to 0 (negative sizes/prices are invalid and
 * are rejected by validation before they reach an exchange).
 *
 * Throws a RangeError when the value cannot be put on the grid exactly: a step
 * with more than MAX_DECIMALS decimals, or a value too large to scale to the
 * step's precision inside the safe-integer range. Snapping to a coarser grid,
 * or sending the raw value, would be silently wrong (#115). The order store
 * turns the error into a refused order.
 */
export function roundToStep(value: number, step: number, mode: RoundingMode = 'floor'): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(step) || step <= 0) return value;

  const stepDecimals = decimalPlaces(step);
  if (stepDecimals > MAX_DECIMALS) {
    throw new RangeError(
      `Cannot snap to step size ${step}: it has ${stepDecimals} decimals, more than the ${MAX_DECIMALS} supported.`,
    );
  }

  // Decimals of the value beyond what fits the safe-integer range are float
  // noise at that magnitude (a double holds ~16 significant digits), so the
  // scale drops them, but never below the step's own precision.
  const headroom = Math.floor(Math.log10(Number.MAX_SAFE_INTEGER / value));
  const decimals = Math.min(Math.max(decimalPlaces(value), stepDecimals), MAX_DECIMALS, headroom);
  const scale = 10 ** decimals;
  if (decimals < stepDecimals || value * scale > Number.MAX_SAFE_INTEGER) {
    throw new RangeError(
      `Cannot snap ${value} to step size ${step}: the value is too large for ${stepDecimals}-decimal precision.`,
    );
  }

  // Rounding here is what actually kills accumulated float noise: three "+"
  // clicks of 0.1 arrive as 0.30000000000000004 and scale to exactly 3e11.
  const scaledValue = Math.round(value * scale);
  const scaledStep = Math.round(step * scale);
  if (scaledStep <= 0) return value;

  // Integer modulo — exact for both operands, unlike `value / step`.
  const remainder = scaledValue % scaledStep;
  const floored = (scaledValue - remainder) / scaledStep;

  let steps: number;
  if (remainder === 0) {
    steps = floored;
  } else if (mode === 'ceil') {
    steps = floored + 1;
  } else if (mode === 'nearest') {
    steps = remainder * 2 >= scaledStep ? floored + 1 : floored;
  } else {
    steps = floored;
  }

  // toFixed re-lands the result on a clean decimal: (3 * 1e11) / 1e12 is exact
  // here, but neighbouring step sizes are not.
  return Number(((steps * scaledStep) / scale).toFixed(decimals));
}

/**
 * Whether a step reported by the exchange can be trusted as a real tick/lot size.
 *
 * CCXT's `market.precision.amount` means different things per venue: on
 * TICK_SIZE exchanges (96 of 110 in ccxt 4.5.45) it is an increment like
 * 0.00001, but on SIGNIFICANT_DIGITS/DECIMAL_PLACES venues it is a DIGIT COUNT.
 * Bitfinex reports `precision.amount = 8`, and treating that as an increment
 * turns one click of the quantity stepper into 8 BTC.
 *
 * Normalising this properly requires `amountToPrecision()` on the server, where
 * the ccxt instance lives. Until then, treat anything above 1 as a digit count
 * and refuse to use it as an increment.
 */
export function isUsableStep(step: number | undefined | null): step is number {
  return typeof step === 'number' && Number.isFinite(step) && step > 0 && step <= 1;
}

/**
 * The step to use for grid snapping, or `undefined` when the exchange's value
 * cannot be trusted (see `isUsableStep`) and rounding must be skipped.
 */
export function safeStep(step: number | undefined | null): number | undefined {
  return isUsableStep(step) ? step : undefined;
}

/**
 * Notional (quote-currency) value of an order, rounded to 8 decimals to strip
 * multiplication noise: 87000.12 * 0.3 is 26100.035999999997 as a raw double.
 */
export function notionalValue(amount: number, price: number): number {
  if (!Number.isFinite(amount) || !Number.isFinite(price)) return 0;
  if (amount <= 0 || price <= 0) return 0;
  return Number((amount * price).toFixed(8));
}

/** Taker fee assumed when the venue reports none (0.1%, the common spot rate). */
export const DEFAULT_TAKER_FEE_RATE = 0.001;

/** The venue's taker fee rate, or the default when it is missing or invalid. */
export function feeRateOrDefault(rate: number | undefined | null): number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? rate : DEFAULT_TAKER_FEE_RATE;
}

/**
 * Quote a BUY must hold: notional plus the taker fee. Venues that charge the
 * fee in quote reject a full-balance buy without this headroom; on venues that
 * take it from the received base it only leaves a fee-sized margin unused.
 */
export function buyCostWithFee(notional: number, feeRate: number): number {
  if (!Number.isFinite(notional) || notional <= 0) return 0;
  return Number((notional * (1 + Math.max(0, feeRate))).toFixed(8));
}

/**
 * Largest BUY amount the quote balance pays for, fee included, floored onto
 * the lot grid so the result is a size the venue accepts as is.
 */
export function maxBuyAmount(available: number, price: number, feeRate: number, stepSize?: number): number {
  if (!Number.isFinite(available) || available <= 0 || !Number.isFinite(price) || price <= 0) return 0;
  const raw = available / (price * (1 + Math.max(0, feeRate)));
  const step = safeStep(stepSize);
  return step ? roundToStep(raw, step, 'floor') : raw;
}

/**
 * Idempotency key for a single submit attempt. Regenerated per attempt and
 * reused across retries of that attempt so a duplicated request can be deduped
 * by the venue instead of becoming a second position.
 *
 * 32 lowercase hex characters: alphanumeric-only and short enough for the
 * strictest common limit (OKX caps clientOrderId at 32).
 */
export function generateClientOrderId(): string {
  const cryptoRef = globalThis.crypto;
  if (cryptoRef?.randomUUID) {
    return cryptoRef.randomUUID().replace(/-/g, '');
  }
  let out = '';
  while (out.length < 32) {
    out += Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
  }
  return out.slice(0, 32);
}

/**
 * What to reset when the instrument changes under an order form that already
 * held a symbol (a group retarget, from the UI or an agent via MCP). Amount and
 * absolute prices were typed for the previous symbol; submitting them on the
 * new one is a wrong-symbol order. Percentage-based stop-loss / take-profit stay.
 * `hadEntry` tells whether anything typed was actually dropped.
 */
export function retargetReset(
  form: Pick<OrderFormData, 'amount' | 'price' | 'stopPrice' | 'takeProfitPrice' | 'stopLossPrice'>,
  advanced?: AdvancedOrderOptions | null,
): { form: Partial<OrderFormData>; advanced: Partial<AdvancedOrderOptions> | null; hadEntry: boolean } {
  const sl = advanced?.stopLoss;
  const tp = advanced?.takeProfit;
  const advHadPrice = !!(sl?.price || sl?.trailingAmount || tp?.price);
  const hadEntry =
    !!(form.amount && form.amount > 0) ||
    !!(form.price || form.stopPrice || form.takeProfitPrice || form.stopLossPrice) ||
    advHadPrice;
  return {
    form: { amount: 0, price: undefined, stopPrice: undefined, takeProfitPrice: undefined, stopLossPrice: undefined },
    advanced: advHadPrice
      ? {
          ...(sl ? { stopLoss: { ...sl, price: undefined, trailingAmount: undefined } } : {}),
          ...(tp ? { takeProfit: { ...tp, price: undefined } } : {}),
        }
      : null,
    hadEntry,
  };
}

/**
 * A decimal number as the user is typing it: digits with at most one separator
 * ("." or ","). Accepts in-progress states such as "", "0", "0." and ".5".
 */
export function isDecimalDraft(s: string): boolean {
  return /^\d*([.,]\d*)?$/.test(s);
}

/** Number value of a draft, or undefined while nothing parseable is typed. */
export function parseDecimalDraft(s: string): number | undefined {
  const n = Number.parseFloat(s.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

/** Plain-notation text for a number (1e-8 -> "0.00000001"); empty for 0/undefined. */
export function formatDecimal(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n) || n === 0) return '';
  return n.toFixed(Math.min(decimalPlaces(n), 20));
}
