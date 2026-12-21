/** An amount with the digits it carries: 12.5, 0.000125, 1,234.57 (no padding zeros). */
export function fmtQty(n: number): string {
  if (!n) return '0';
  const a = Math.abs(n);
  if (a < 1) return n.toLocaleString('en-US', { maximumSignificantDigits: 6 });
  return n.toLocaleString('en-US', { maximumFractionDigits: a >= 1000 ? 2 : 4 });
}

/** A number as plain decimal text, every digit kept and never in exponent form (1e-7 as 0.0000001): for an input field or a confirmation. */
export function plainDecimal(n: number): string {
  if (!Number.isFinite(n)) return '';
  const s = String(n);
  if (!/e/i.test(s)) return s;
  return n.toFixed(20).replace(/\.?0+$/, '');
}
