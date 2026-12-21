/** An amount with the digits it carries: 12.5, 0.000125, 1,234.57 (no padding zeros). */
export function fmtQty(n: number): string {
  if (!n) return '0';
  const a = Math.abs(n);
  if (a < 1) return n.toLocaleString('en-US', { maximumSignificantDigits: 6 });
  return n.toLocaleString('en-US', { maximumFractionDigits: a >= 1000 ? 2 : 4 });
}
