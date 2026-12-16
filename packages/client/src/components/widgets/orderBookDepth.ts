/**
 * Depth chart data for the Order Book widget (#44): cumulative size on each
 * side of the book, out from the best prices, over a price window centred on
 * the mid so neither side dwarfs the other just because more of it was sent.
 */

export interface DepthLevel {
  price: number;
  amount: number;
}

export interface DepthPoint {
  price: number;
  /** Bid size at this price or better (higher), present on bid points only. */
  bid?: number;
  /** Ask size at this price or better (lower), present on ask points only. */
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

const valid = (l: DepthLevel) => Number.isFinite(l.price) && Number.isFinite(l.amount) && l.amount > 0;

export function buildDepthSeries(bids: DepthLevel[], asks: DepthLevel[], maxLevels = 500): DepthSeries | null {
  const b = bids.filter(valid).sort((x, y) => y.price - x.price).slice(0, maxLevels);
  const a = asks.filter(valid).sort((x, y) => x.price - y.price).slice(0, maxLevels);
  if (b.length === 0 && a.length === 0) return null;

  const bestBid = b[0]?.price;
  const bestAsk = a[0]?.price;
  const mid =
    bestBid !== undefined && bestAsk !== undefined ? (bestBid + bestAsk) / 2 : (bestBid ?? bestAsk) as number;
  const bidReach = b.length > 0 ? mid - b[b.length - 1].price : 0;
  const askReach = a.length > 0 ? a[a.length - 1].price - mid : 0;
  // Both sides shown over the same distance from the mid: the shorter reach,
  // unless one side is a single level at the mid (reach 0), then the longer.
  const both = b.length > 0 && a.length > 0;
  const shorter = Math.min(bidReach, askReach);
  const halfRange = both && shorter > 0 ? shorter : Math.max(bidReach, askReach);

  let bidTotal = 0;
  const bidPoints: DepthPoint[] = [];
  for (const level of b) {
    if (level.price < mid - halfRange) break;
    bidTotal += level.amount;
    bidPoints.push({ price: level.price, bid: bidTotal });
  }
  let askTotal = 0;
  const askPoints: DepthPoint[] = [];
  for (const level of a) {
    if (level.price > mid + halfRange) break;
    askTotal += level.amount;
    askPoints.push({ price: level.price, ask: askTotal });
  }

  const points = [...bidPoints.reverse(), ...askPoints].sort((x, y) => x.price - y.price);
  const domain: [number, number] = halfRange > 0 ? [mid - halfRange, mid + halfRange] : [mid * 0.999, mid * 1.001];
  return { points, mid, domain, bidTotal, askTotal };
}
