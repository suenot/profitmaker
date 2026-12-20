/**
 * Money math for order entry (ported from the React client's utils/orderMath).
 *
 * Prices and amounts are JS numbers (IEEE-754 doubles), which cannot hold
 * decimal fractions exactly: 0.1 + 0.2 is 0.30000000000000004. Exchanges want
 * sizes on their lot grid and prices on their tick grid, and a value carrying
 * float noise is refused or cut by the venue. So the snapping here works on
 * integers, and every function is pure so it can be tested directly.
 *
 * The steps come from `market.info`, which the server already turns into real
 * increments for every ccxt precision mode; any positive step is used as it is
 * (the React client dropped steps above 1, such as a 5-dollar tick).
 */

/** The most decimals a step may have; 1e15 is the last power of ten below MAX_SAFE_INTEGER. */
const MAX_DECIMALS = 12;

/** Decimal places of `n`, exponent notation included (1e-8 is 8); 0 for integers and non-finite input. */
export function decimalPlaces(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const s = String(Math.abs(n));
  const e = s.indexOf('e');
  if (e !== -1) {
    const mantissa = s.slice(0, e);
    const exponent = Number(s.slice(e + 1));
    return Math.max(0, (mantissa.split('.')[1] ?? '').length - exponent);
  }
  return (s.split('.')[1] ?? '').length;
}

/** A step that can put a value on a grid: positive and finite. */
export function isStep(step: number | null | undefined): step is number {
  return typeof step === 'number' && Number.isFinite(step) && step > 0;
}

export type RoundingMode = 'floor' | 'ceil' | 'nearest';

/**
 * Puts `value` on the grid of `step`. `floor` never returns more than the
 * value (order amounts); for a limit price `floor` suits a buy (never bid
 * higher) and `ceil` a sell (never ask lower). Zero or less gives 0; an
 * unusable step returns the value as it is.
 *
 * Throws a RangeError when the value cannot be put on the grid exactly: a step
 * with more than 12 decimals, or a value too large for the step's precision in
 * the safe-integer range. Sending a coarser or raw value would be silently wrong.
 */
export function roundToStep(value: number, step: number, mode: RoundingMode = 'floor'): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!isStep(step)) return value;
  const stepDecimals = decimalPlaces(step);
  if (stepDecimals > MAX_DECIMALS) {
    throw new RangeError(`Cannot snap to step size ${step}: it has ${stepDecimals} decimals, more than the ${MAX_DECIMALS} supported.`);
  }
  // Decimals beyond what fits the safe-integer range are float noise at this
  // magnitude, so the scale drops them, but never below the step's own precision.
  const headroom = Math.floor(Math.log10(Number.MAX_SAFE_INTEGER / value));
  const decimals = Math.min(Math.max(decimalPlaces(value), stepDecimals), MAX_DECIMALS, headroom);
  const scale = 10 ** decimals;
  if (decimals < stepDecimals || value * scale > Number.MAX_SAFE_INTEGER) {
    throw new RangeError(`Cannot snap ${value} to step size ${step}: the value is too large for ${stepDecimals}-decimal precision.`);
  }
  const scaledStep = Math.round(step * scale);
  if (scaledStep <= 0) return value;
  // A product within a few units in the last place of an integer is that
  // integer: the float noise of the value or of the scaling (0.07 * 100 is
  // 7.000000000000001, three clicks of 0.1 give 0.30000000000000004). Anything
  // further off is a real remainder below the scale (0.0000000199999 at 1e12,
  // 0.001234560000001), which floor, ceil and nearest must see.
  const raw = value * scale;
  const near = Math.round(raw);
  let steps: number;
  if (Math.abs(raw - near) <= 8 * Number.EPSILON * Math.max(1, Math.abs(raw))) {
    // Integer modulo: exact for both operands, unlike `value / step`.
    const remainder = near % scaledStep;
    const floored = (near - remainder) / scaledStep;
    steps = remainder === 0 ? floored : mode === 'ceil' ? floored + 1 : mode === 'nearest' && remainder * 2 >= scaledStep ? floored + 1 : floored;
  } else {
    const q = raw / scaledStep;
    steps = mode === 'floor' ? Math.floor(q) : mode === 'ceil' ? Math.ceil(q) : Math.round(q);
  }
  return Number(((steps * scaledStep) / scale).toFixed(decimals));
}

/** `a * b` rounded to 8 decimals, which strips the multiplication noise (87000.12 * 0.3). */
export function product(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return 0;
  return Number((a * b).toFixed(8));
}

/** Taker fee assumed for estimates: `market.info` does not carry the venue's rate (0.1%, the common spot rate). */
export const ASSUMED_TAKER_FEE = 0.001;

/** Quote a buy must hold: its value plus the fee, so a full-balance buy does not bounce at the venue. */
export function withFee(value: number, feeRate: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Number((value * (1 + Math.max(0, feeRate))).toFixed(8));
}

/** The largest buy amount `available` quote pays for at `price`, fee included, floored onto the lot grid. */
export function maxBuyAmount(available: number, price: number, feeRate: number, step?: number | null): number {
  if (!Number.isFinite(available) || available <= 0 || !Number.isFinite(price) || price <= 0) return 0;
  const raw = available / (price * (1 + Math.max(0, feeRate)));
  return isStep(step) ? roundToStep(raw, step, 'floor') : raw;
}

/**
 * Idempotency key of one submit: 32 lowercase hex characters, inside the
 * strictest common limit (OKX: 32 alphanumeric), so a repeated request is
 * deduplicated by the venue instead of opening a second position.
 */
export function clientOrderId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '');
  let out = '';
  while (out.length < 32) out += Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
  return out.slice(0, 32);
}

/** A decimal as the user types it: digits with at most one "." or ","; "", "0." and ".5" pass. */
export function isDecimalDraft(s: string): boolean {
  return /^\d*([.,]\d*)?$/.test(s);
}

/** The number a draft holds, or undefined while nothing parseable is typed. */
export function parseDecimalDraft(s: string): number | undefined {
  const n = Number.parseFloat(s.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

/** Plain-notation text of a number (1e-8 is "0.00000001"); empty for 0 and undefined. */
export function formatDecimal(n: number | null | undefined): string {
  if (n === undefined || n === null || !Number.isFinite(n) || n === 0) return '';
  return n.toFixed(Math.min(decimalPlaces(n), 20));
}
