/** UTC wall time with six fractional digits, from integer µs. */
export function formatUs(tsUs: number): string {
  const d = new Date(Math.floor(tsUs / 1000));
  const p2 = (n: number) => String(n).padStart(2, '0');
  const frac = String(tsUs % 1_000_000).padStart(6, '0');
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}.${frac}`;
}
