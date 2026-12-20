/**
 * Enough decimal places to keep small prices visible and adjacent levels
 * distinct. The configured value stays a lower bound, so a low default cannot
 * turn a price such as 0.000341 into 0.00.
 */
export function adaptivePriceDecimals(prices: readonly number[], minimumDecimals = 2, maximumDecimals = 12): number {
  const maximum = Math.max(0, Math.min(100, Math.floor(maximumDecimals)));
  const minimum = Math.max(0, Math.min(maximum, Math.floor(minimumDecimals)));
  const valid = prices.filter((p) => Number.isFinite(p) && p > 0).sort((a, b) => a - b);
  if (valid.length === 0) return minimum;
  const magnitude = Math.max(0, Math.ceil(-Math.log10(valid[0]!)) + 2);
  let gap = Number.POSITIVE_INFINITY;
  for (let i = 1; i < valid.length; i++) {
    // Rounded to 8 digits: 88393.33 - 88393.32 is 0.0099999999948, which
    // would ask for a third decimal (the React client showed 88393.330).
    const d = Number((valid[i]! - valid[i - 1]!).toPrecision(8));
    if (d > 0 && d < gap) gap = d;
  }
  const gapDecimals = Number.isFinite(gap) ? Math.max(0, Math.ceil(-Math.log10(gap) - 1e-10)) : 0;
  return Math.min(maximum, Math.max(minimum, magnitude, gapDecimals));
}

const priceFormats = [
  [1000, new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })],
  [1, new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })],
  [0.01, new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })],
  [0, new Intl.NumberFormat('en-US', { minimumFractionDigits: 6, maximumFractionDigits: 8 })],
] as const;

/** A price with grouping and decimals by its size (React: formatPrice): 88,379.32, 1.2345, 0.012345. */
export function formatPrice(price: number): string {
  if (price === 0) return '0.00';
  const f = priceFormats.find(([from]) => price >= from) ?? priceFormats[3];
  return f[1].format(price);
}

/** 1.23K, 4.56M, or two decimals below a thousand. */
export function formatCompact(value: number): string {
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(2) + 'M';
  if (value >= 1_000) return (value / 1_000).toFixed(2) + 'K';
  return value.toFixed(2);
}

const grouped = new Map<string, Intl.NumberFormat>();
/** en-US digits with thousands separators and between min and max decimals. */
export function formatGrouped(value: number, minDecimals = 2, maxDecimals = minDecimals): string {
  const key = minDecimals + ':' + maxDecimals;
  let f = grouped.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-US', { minimumFractionDigits: minDecimals, maximumFractionDigits: maxDecimals });
    grouped.set(key, f);
  }
  return f.format(value);
}

/**
 * Decimals a size needs: two from 1 up, and below 1 enough for two
 * significant digits (at most 8), so 0.0042 is not printed as 0.00.
 */
export function sizeDecimals(amount: number): number {
  const a = Math.abs(amount);
  if (!(a > 0) || a >= 1) return 2;
  return Math.min(8, Math.max(2, Math.ceil(-Math.log10(a) - 1e-10) + 1));
}

/** A trade size with the digits it needs (see sizeDecimals); below 1e-8, two significant digits in exponent form. */
export function formatSize(amount: number): string {
  const a = Math.abs(amount);
  if (a > 0 && a < 1e-8) return amount.toExponential(1);
  return formatGrouped(amount, 2, sizeDecimals(amount));
}

/**
 * Decimal places a number needs to print exactly, at most `max` (0.25 needs
 * 2, 10 needs 0, 2e-9 needs 9). The tolerance is relative, so float noise
 * (0.30000000000000004) does not ask for more and a tiny step is not taken
 * for zero.
 */
export function decimalsOf(value: number, max = 12): number {
  const v = Math.abs(value);
  if (!Number.isFinite(v) || v === 0) return 0;
  for (let d = 0; d < max; d++) {
    const x = v * 10 ** d;
    const r = Math.round(x);
    if (r !== 0 && Math.abs(x - r) <= 1e-9 * x) return d;
  }
  return max;
}

/** Decimals that print every given price exactly: at least `min`, at most `max` (trade prices carry the tick). */
export function sourceDecimals(prices: readonly number[], min = 2, max = 8): number {
  let d = min;
  for (const p of prices) if (Number.isFinite(p) && p > 0) d = Math.max(d, decimalsOf(p, max));
  return Math.min(max, d);
}
