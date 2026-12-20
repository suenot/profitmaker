/** Path of an annular sector from angle a0 to a1 (radians, clockwise from the x axis). */
export function sectorPath(cx: number, cy: number, inner: number, outer: number, a0: number, a1: number): string {
  const at = (r: number, a: number) => `${(cx + r * Math.cos(a)).toFixed(3)} ${(cy + r * Math.sin(a)).toFixed(3)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${at(outer, a0)} A${outer} ${outer} 0 ${large} 1 ${at(outer, a1)} L${at(inner, a1)} A${inner} ${inner} 0 ${large} 0 ${at(inner, a0)} Z`;
}

export interface Slice<T> {
  item: T;
  a0: number;
  a1: number;
}

/**
 * Slices of a donut for positive values, from the top clockwise, with a gap of
 * `padDeg` between slices (none for a single slice; smaller when there are
 * many, so the gaps never take more than half the circle). Empty without a positive value.
 */
export function slices<T>(items: readonly T[], value: (t: T) => number, padDeg = 1): Slice<T>[] {
  const kept = items.filter((t) => value(t) > 0);
  const sum = kept.reduce((s, t) => s + value(t), 0);
  if (!(sum > 0)) return [];
  const pad = kept.length > 1 ? Math.min((padDeg * Math.PI) / 180, Math.PI / kept.length) : 0;
  const sweep = 2 * Math.PI - pad * kept.length;
  let a = -Math.PI / 2;
  return kept.map((item) => {
    const a0 = a;
    const a1 = a0 + (sweep * value(item)) / sum;
    a = a1 + pad;
    return { item, a0, a1 };
  });
}
