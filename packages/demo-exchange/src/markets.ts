import { DemoExchangeError } from './errors';
import { fnv1a, unit } from './rng';
import { US_PER_MS } from './clock';

export type DemoMarketType = 'spot' | 'swap' | 'future';

/**
 * One market of the demo venue. Prices and amounts move in fixed increments
 * (ccxt TICK_SIZE mode): `tick` and `step` are at most 1, so clients that read
 * precision as an increment work unchanged.
 */
export interface DemoMarket {
  id: string;
  symbol: string;
  base: string;
  quote: string;
  /** Settlement currency of a contract; equals quote (linear contracts only). */
  settle?: string;
  type: DemoMarketType;
  contract: boolean;
  /** Expiry of a dated future, µs. */
  expiryUs?: number;
  active: boolean;
  priceDecimals: number;
  amountDecimals: number;
  tick: number;
  step: number;
  /** Smallest order value in quote currency. */
  minCost: number;
  maker: number;
  taker: number;
  maxLeverage?: number;
}

/** Reference USD prices. The invented price path wanders around them. */
const ANCHORS_USD: Record<string, number> = {
  BTC: 64000,
  ETH: 3200,
  SOL: 145,
  BNB: 580,
  XRP: 0.52,
  DOGE: 0.12,
  ADA: 0.45,
  TON: 5.5,
  LINK: 14,
  AVAX: 28,
};

const STABLECOINS = new Set(['USDT', 'USDC', 'USD', 'FDUSD', 'DAI', 'TUSD', 'BUSD']);

export function isStablecoin(code: string): boolean {
  return STABLECOINS.has(code);
}

/** Reference USD price of a currency: listed, 1 for a stablecoin, else fixed per code between 0.01 and 1000. */
export function anchorUsd(code: string): number {
  if (STABLECOINS.has(code)) return 1;
  // Own keys only: a code such as "constructor" must not read Object.prototype.
  if (Object.prototype.hasOwnProperty.call(ANCHORS_USD, code)) return ANCHORS_USD[code]!;
  const raw = 10 ** (-2 + 5 * unit(0, fnv1a(code)));
  return Number(raw.toPrecision(3));
}

const SPOT_BASES = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'TON', 'LINK', 'AVAX'];
const EXTRA_SPOT = ['ETH/BTC', 'SOL/BTC', 'BTC/USDC', 'ETH/USDC'];
const SWAP_BASES = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE'];
const FUTURE_BASES = ['BTC'];

const SYMBOL_RE = /^([A-Z0-9]{1,20})\/([A-Z0-9]{1,20})(?::([A-Z0-9]{1,20})(?:-(\d{6}))?)?$/;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function lastFridayUtcMs(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  const back = (lastDay.getUTCDay() - 5 + 7) % 7;
  return Date.UTC(year, month, lastDay.getUTCDate() - back, 8);
}

/** The next `count` quarterly expiries after nowUs: last Friday of Mar, Jun, Sep, Dec at 08:00 UTC. */
export function quarterlyExpiriesUs(nowUs: number, count = 2): number[] {
  const now = new Date(Math.floor(nowUs / US_PER_MS));
  let year = now.getUTCFullYear();
  let month = Math.floor(now.getUTCMonth() / 3) * 3 + 2;
  const out: number[] = [];
  while (out.length < count) {
    const expiry = lastFridayUtcMs(year, month) * US_PER_MS;
    if (expiry > nowUs) out.push(expiry);
    month += 3;
    if (month > 11) {
      month -= 12;
      year += 1;
    }
  }
  return out;
}

export function expiryCode(expiryUs: number): string {
  const d = new Date(Math.floor(expiryUs / US_PER_MS));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getUTCFullYear() % 100)}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`;
}

/**
 * Expiry of a YYMMDD contract code, 08:00 UTC. The century is the one that puts
 * the date within 50 years of nowUs, so codes keep working across 2099-2100.
 */
function expiryFromCode(code: string, nowUs: number): number | null {
  const yy = Number(code.slice(0, 2));
  const mm = Number(code.slice(2, 4));
  const dd = Number(code.slice(4, 6));
  const nowYear = new Date(Math.floor(nowUs / US_PER_MS)).getUTCFullYear();
  let year = nowYear - (nowYear % 100) + yy;
  if (year < nowYear - 50) year += 100;
  else if (year >= nowYear + 50) year -= 100;
  const ms = Date.UTC(year, mm - 1, dd, 8);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
  return ms * US_PER_MS;
}

export function decimalsForPrice(price: number): number {
  return clamp(5 - Math.floor(Math.log10(price)), 2, 8);
}

export function decimalsForAmount(baseUsd: number): number {
  return clamp(Math.floor(Math.log10(baseUsd)) + 1, 0, 8);
}

export function increment(decimals: number): number {
  return Number(`1e-${decimals}`);
}

/**
 * Build the market for a unified ccxt symbol: BASE/QUOTE (spot),
 * BASE/QUOTE:QUOTE (linear perpetual) or BASE/QUOTE:QUOTE-YYMMDD (dated future,
 * expiring 08:00 UTC that day). Throws BadSymbol for anything else.
 */
export function marketFor(symbol: string, nowUs: number): DemoMarket {
  const m = SYMBOL_RE.exec(symbol);
  if (!m) throw new DemoExchangeError('BadSymbol', `demo venue does not have market symbol ${symbol}`);
  const [, base = '', quote = '', settle, expiry] = m;
  if (base === quote) throw new DemoExchangeError('BadSymbol', `demo venue does not have market symbol ${symbol}`);
  if (settle !== undefined && settle !== quote) {
    throw new DemoExchangeError('BadSymbol', `demo venue lists linear contracts only, not ${symbol}`);
  }
  const type: DemoMarketType = settle === undefined ? 'spot' : expiry === undefined ? 'swap' : 'future';
  let expiryUs: number | undefined;
  if (expiry !== undefined) {
    const parsed = expiryFromCode(expiry, nowUs);
    if (parsed === null) throw new DemoExchangeError('BadSymbol', `demo venue does not have market symbol ${symbol}`);
    expiryUs = parsed;
  }
  const baseUsd = anchorUsd(base);
  const priceDecimals = decimalsForPrice(baseUsd / anchorUsd(quote));
  const amountDecimals = decimalsForAmount(baseUsd);
  const contract = type !== 'spot';
  const id = type === 'spot' ? `${base}-${quote}` : type === 'swap' ? `${base}-${quote}-SWAP` : `${base}-${quote}-${expiry}`;
  const market: DemoMarket = {
    id,
    symbol,
    base,
    quote,
    type,
    contract,
    active: expiryUs === undefined || expiryUs > nowUs,
    priceDecimals,
    amountDecimals,
    tick: increment(priceDecimals),
    step: increment(amountDecimals),
    minCost: isStablecoin(quote) ? 5 : Number((5 / anchorUsd(quote)).toPrecision(1)),
    maker: contract ? 0.0002 : 0.001,
    taker: contract ? 0.0005 : 0.001,
  };
  if (settle !== undefined) market.settle = settle;
  if (expiryUs !== undefined) market.expiryUs = expiryUs;
  if (contract) market.maxLeverage = base === 'BTC' ? 125 : base === 'ETH' ? 100 : 50;
  return market;
}

/** Like marketFor, but null instead of an error. */
export function tryMarketFor(symbol: string, nowUs: number): DemoMarket | null {
  try {
    return marketFor(symbol, nowUs);
  } catch {
    return null;
  }
}

/** The markets the venue lists: spot pairs, linear perpetuals and the next two BTC quarterlies. */
export function listedSymbols(nowUs: number): string[] {
  const spot = [...SPOT_BASES.map(b => `${b}/USDT`), ...EXTRA_SPOT];
  const swaps = SWAP_BASES.map(b => `${b}/USDT:USDT`);
  const futures = FUTURE_BASES.flatMap(b => quarterlyExpiriesUs(nowUs).map(e => `${b}/USDT:USDT-${expiryCode(e)}`));
  return [...spot, ...swaps, ...futures];
}
