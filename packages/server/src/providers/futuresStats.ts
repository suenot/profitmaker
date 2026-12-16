import type { FuturesStats, FuturesStatsSection } from '@profitmaker/types';

/**
 * Futures market statistics (#50): pure helpers plus the ccxt reader the
 * provider calls. Kept apart from ccxtProvider.ts so the picking and shaping
 * rules are tested without an exchange.
 */

const msToUs = (ms: unknown): number | undefined => {
  const n = Number(ms);
  return ms != null && Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : undefined;
};

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

const isContract = (m: any) => !!m && (m.swap || m.future) && !m.option;

/**
 * The derivatives market behind `symbol`. A contract symbol is used as is.
 * A spot pair (or an unknown contract id) resolves by base and quote: first
 * the linear perpetual settled in the quote, then any perpetual, then the
 * nearest dated future that has not expired. Null when there is none.
 */
export function pickContractMarket(markets: Record<string, any>, symbol: string, nowMs: number): any | null {
  const exact = markets[symbol];
  if (isContract(exact) && exact.active !== false) return exact;

  let base = exact?.base;
  let quote = exact?.quote;
  if (!base || !quote) {
    const m = /^([^/]+)\/([^:]+)/.exec(symbol);
    if (!m) return null;
    [, base, quote] = m;
  }

  const candidates = Object.values(markets).filter(
    (m: any) => isContract(m) && m.active !== false && m.base === base && m.quote === quote,
  );
  const swaps = candidates.filter((m: any) => m.swap);
  const linearSwap = swaps.find((m: any) => m.linear && (m.settle ?? m.quote) === quote);
  if (linearSwap) return linearSwap;
  if (swaps.length) return swaps[0];

  const futures = candidates
    .filter((m: any) => m.future && (num(m.expiry) ?? Infinity) > nowMs)
    .sort((a: any, b: any) => (num(a.expiry) ?? Infinity) - (num(b.expiry) ?? Infinity));
  return futures[0] ?? null;
}

/** ccxt funding interval string ('8h', '30m', '1d') in hours. */
export function parseIntervalHours(interval: unknown): number | undefined {
  if (typeof interval !== 'string') return undefined;
  const m = /^(\d+(?:\.\d+)?)\s*([mhd])$/i.exec(interval.trim());
  if (!m) return undefined;
  const value = Number(m[1]);
  const unit = m[2].toLowerCase();
  const hours = unit === 'm' ? value / 60 : unit === 'd' ? value * 24 : value;
  return hours > 0 ? hours : undefined;
}

/**
 * Funding interval measured from history: the gap between the two latest
 * settlements, in whole hours. Undefined when the gap is not a plausible
 * interval (missing rows, under 1h or over a day).
 */
export function intervalFromHistory(rows: unknown): number | undefined {
  if (!Array.isArray(rows)) return undefined;
  const ts = rows
    .map((r: any) => num(r?.timestamp))
    .filter((t): t is number => t !== undefined)
    .sort((a, b) => a - b);
  if (ts.length < 2) return undefined;
  const hours = Math.round((ts[ts.length - 1] - ts[ts.length - 2]) / 3_600_000);
  return hours >= 1 && hours <= 24 ? hours : undefined;
}

/** The first settlement still ahead of now: ccxt puts it in fundingTimestamp or nextFundingTimestamp depending on the exchange. */
export function nextFundingMs(funding: any, nowMs: number): number | undefined {
  for (const key of ['fundingTimestamp', 'nextFundingTimestamp']) {
    const t = num(funding?.[key]);
    if (t !== undefined && t > nowMs) return t;
  }
  return undefined;
}

export interface FuturesStatsParts {
  requestedSymbol: string;
  market: any;
  ticker?: any;
  funding?: any;
  openInterest?: any;
  fundingIntervalHours?: number;
  unsupported: FuturesStatsSection[];
  failed: FuturesStatsSection[];
  nowMs: number;
}

/** Shape the raw ccxt answers into one snapshot; times become µs. */
export function toFuturesStats(p: FuturesStatsParts): FuturesStats {
  const { market, ticker, funding, openInterest } = p;
  const kind: FuturesStats['kind'] = market.swap ? 'swap' : 'future';
  const linear = market.linear === true ? true : market.inverse === true ? false : undefined;
  const contractSize = num(market.contractSize);

  const lastPrice = num(ticker?.last) ?? num(ticker?.close);
  const markPrice = num(funding?.markPrice) ?? num(ticker?.markPrice);
  const indexPrice = num(funding?.indexPrice) ?? num(ticker?.indexPrice);

  const oiAmount = num(openInterest?.openInterestAmount);
  let oiValue = num(openInterest?.openInterestValue);
  if (oiValue === undefined && oiAmount !== undefined && contractSize !== undefined) {
    // Linear: contracts × base per contract × price. Inverse: each contract is
    // worth contractSize in the quote already.
    const price = markPrice ?? lastPrice;
    if (linear === true && price !== undefined) oiValue = oiAmount * contractSize * price;
    else if (linear === false) oiValue = oiAmount * contractSize;
  }

  const fundingIntervalHours = p.fundingIntervalHours ?? parseIntervalHours(funding?.interval);

  return {
    symbol: market.symbol,
    requestedSymbol: p.requestedSymbol,
    kind,
    base: market.base,
    quote: market.quote,
    settle: market.settle,
    linear,
    contractSize,
    expiryUs: kind === 'future' ? msToUs(market.expiry) : undefined,
    lastPrice,
    markPrice,
    indexPrice,
    change24hPercent: num(ticker?.percentage),
    volume24hQuote: num(ticker?.quoteVolume),
    fundingRate: num(funding?.fundingRate),
    predictedFundingRate: num(funding?.nextFundingRate),
    fundingIntervalHours,
    nextFundingUs: msToUs(nextFundingMs(funding, p.nowMs)),
    openInterest: oiAmount,
    openInterestValue: oiValue,
    asOfUs: Math.round(p.nowMs * 1000),
    unsupported: p.unsupported,
    failed: p.failed,
  };
}

// Funding intervals change rarely; measuring one can cost a history call, so
// keep it for a while per exchange and contract.
const INTERVAL_TTL_MS = 6 * 3_600_000;
const intervalCache = new Map<string, { hours: number; atMs: number }>();

/** Test hook. */
export function clearFundingIntervalCache(): void {
  intervalCache.clear();
}

async function fundingIntervalOf(ex: any, symbol: string, funding: any, nowMs: number): Promise<number | undefined> {
  const reported = parseIntervalHours(funding?.interval);
  const key = `${ex.id}:${symbol}`;
  if (reported !== undefined) {
    intervalCache.set(key, { hours: reported, atMs: nowMs });
    return reported;
  }
  const cached = intervalCache.get(key);
  if (cached && nowMs - cached.atMs < INTERVAL_TTL_MS) return cached.hours;

  let hours: number | undefined;
  if (ex.has?.fetchFundingInterval) {
    hours = await ex.fetchFundingInterval(symbol).then((r: any) => parseIntervalHours(r?.interval), () => undefined);
  }
  if (hours === undefined && ex.has?.fetchFundingRateHistory) {
    hours = await ex.fetchFundingRateHistory(symbol, undefined, 3).then(intervalFromHistory, () => undefined);
  }
  if (hours !== undefined) intervalCache.set(key, { hours, atMs: nowMs });
  return hours;
}

/**
 * Read one derivatives market from a ccxt instance: ticker, funding and open
 * interest in parallel. A section the exchange lacks is listed in
 * `unsupported`, one that failed this time in `failed`; only when every
 * call fails does it throw (the ticker error, mapped by the route).
 */
export async function readFuturesStats(ex: any, symbol: string, now: () => number = Date.now): Promise<FuturesStats | null> {
  await ex.loadMarkets();
  const market = pickContractMarket(ex.markets || {}, symbol, now());
  if (!market) return null;

  const has = ex.has || {};
  const unsupported: FuturesStatsSection[] = [];
  const skip = (section: FuturesStatsSection) => {
    unsupported.push(section);
    return Promise.resolve(undefined);
  };
  // A dated future has no funding: nothing to ask for and nothing missing.
  const wantFunding = !!market.swap;

  const [t, f, o] = await Promise.allSettled([
    ex.fetchTicker(market.symbol),
    !wantFunding ? Promise.resolve(undefined) : has.fetchFundingRate ? ex.fetchFundingRate(market.symbol) : skip('fundingRate'),
    has.fetchOpenInterest ? ex.fetchOpenInterest(market.symbol) : skip('openInterest'),
  ]);

  const failed: FuturesStatsSection[] = [];
  if (t.status === 'rejected') failed.push('ticker');
  if (f.status === 'rejected') failed.push('fundingRate');
  if (o.status === 'rejected') failed.push('openInterest');
  const asked = 1 + (wantFunding && has.fetchFundingRate ? 1 : 0) + (has.fetchOpenInterest ? 1 : 0);
  if (failed.length === asked && t.status === 'rejected') throw t.reason;

  const funding = f.status === 'fulfilled' ? f.value : undefined;
  const nowMs = now();
  const fundingIntervalHours = funding ? await fundingIntervalOf(ex, market.symbol, funding, nowMs) : undefined;

  return toFuturesStats({
    requestedSymbol: symbol,
    market,
    ticker: t.status === 'fulfilled' ? t.value : undefined,
    funding,
    openInterest: o.status === 'fulfilled' ? o.value : undefined,
    fundingIntervalHours,
    unsupported,
    failed,
    nowMs,
  });
}
