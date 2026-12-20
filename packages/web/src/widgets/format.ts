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

/**
 * Decimals for prices of one instrument by their size alone: two from 1 up,
 * more for small prices (0.000341 keeps its digits). For a trade tape, where
 * the gaps between prints say nothing about the tick.
 */
export function magnitudeDecimals(prices: readonly number[], minimumDecimals = 2, maximumDecimals = 8): number {
  let smallest = Infinity;
  for (const p of prices) if (Number.isFinite(p) && p > 0 && p < smallest) smallest = p;
  if (!Number.isFinite(smallest)) return minimumDecimals;
  return Math.min(maximumDecimals, Math.max(minimumDecimals, Math.ceil(-Math.log10(smallest)) + 2));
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

/** A trade size with the digits it needs (see sizeDecimals). */
export function formatSize(amount: number): string {
  return formatGrouped(amount, 2, sizeDecimals(amount));
}
