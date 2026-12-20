import type { BookLevel } from '@profitmaker/types/contract';

/**
 * Depth chart data: cumulative size on each side of the book, out from the
 * best prices, over a price window centred on the mid so neither side dwarfs
 * the other just because more of it was sent.
 */
export interface DepthPoint {
  price: number;
  /** Bid size at this price or better (higher), on bid points only. */
  bid?: number;
  /** Ask size at this price or better (lower), on ask points only. */
  ask?: number;
}

export interface DepthSeries {
  /** Ascending by price: bids first, then asks. */
  points: DepthPoint[];
  mid: number;
  domain: [number, number];
  bidTotal: number;
  askTotal: number;
}

const valid = ([p, a]: BookLevel) => Number.isFinite(p) && Number.isFinite(a) && a > 0;

export function buildDepthSeries(bids: readonly BookLevel[], asks: readonly BookLevel[], maxLevels = 500): DepthSeries | null {
  const b = bids.filter(valid).sort((x, y) => y[0] - x[0]).slice(0, maxLevels);
  const a = asks.filter(valid).sort((x, y) => x[0] - y[0]).slice(0, maxLevels);
  if (b.length === 0 && a.length === 0) return null;
  const bestBid = b[0]?.[0];
  const bestAsk = a[0]?.[0];
  const mid = bestBid !== undefined && bestAsk !== undefined ? (bestBid + bestAsk) / 2 : ((bestBid ?? bestAsk) as number);
  const bidReach = b.length > 0 ? mid - b[b.length - 1]![0] : 0;
  const askReach = a.length > 0 ? a[a.length - 1]![0] - mid : 0;
  // Both sides over the same distance from the mid: the shorter reach, unless
  // one side is a single level at the mid (reach 0), then the longer.
  const shorter = Math.min(bidReach, askReach);
  const halfRange = b.length > 0 && a.length > 0 && shorter > 0 ? shorter : Math.max(bidReach, askReach);

  let bidTotal = 0;
  const bidPoints: DepthPoint[] = [];
  for (const [price, amount] of b) {
    if (price < mid - halfRange) break;
    bidTotal += amount;
    bidPoints.push({ price, bid: bidTotal });
  }
  let askTotal = 0;
  const askPoints: DepthPoint[] = [];
  for (const [price, amount] of a) {
    if (price > mid + halfRange) break;
    askTotal += amount;
    askPoints.push({ price, ask: askTotal });
  }
  const points = [...bidPoints.reverse(), ...askPoints].sort((x, y) => x.price - y.price);
  const domain: [number, number] = halfRange > 0 ? [mid - halfRange, mid + halfRange] : [mid * 0.999, mid * 1.001];
  return { points, mid, domain, bidTotal, askTotal };
}

/** Bid depth at a price: the size you can sell into down to it. */
export function bidDepthAt(points: readonly DepthPoint[], price: number): number {
  let depth = 0;
  for (const p of points) if (p.bid !== undefined && p.price >= price) depth = Math.max(depth, p.bid);
  return depth;
}

/** Ask depth at a price: the size you can buy up to it. */
export function askDepthAt(points: readonly DepthPoint[], price: number): number {
  let depth = 0;
  for (const p of points) if (p.ask !== undefined && p.price <= price) depth = Math.max(depth, p.ask);
  return depth;
}

/** 1.2K, 3.4M, or three significant digits. */
export function compactAmount(value: number): string {
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + 'M';
  if (value >= 1_000) return (value / 1_000).toFixed(1) + 'K';
  // Only zeros after the point go: 120 stays 120 (the React chart printed 12).
  const s = value.toPrecision(3);
  return s.includes('.') && !s.includes('e') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}
