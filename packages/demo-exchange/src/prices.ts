import { fnv1a, unit } from './rng';
import { anchorUsd, isStablecoin, type DemoMarket } from './markets';
import { US_PER_DAY, US_PER_HOUR, US_PER_SECOND } from './clock';

/**
 * The invented price path. The log USD price of a currency is its reference
 * price plus value noise: octaves with periods of 15 s × 4^k (15 s up to about
 * two years) and amplitudes growing with the square root of the period, like a
 * random walk, but bounded and the same on every run. Half of every move is a
 * market factor shared by all coins, so they rise and fall together.
 */
const OCTAVES = 12;
const BASE_PERIOD_US = 15 * US_PER_SECOND;
/** Amplitude of the 15 s octave, set so daily log returns have a standard deviation near 3%. */
export const BASE_AMPLITUDE = 4.35e-4;
const PERIOD_US = Array.from({ length: OCTAVES }, (_, k) => BASE_PERIOD_US * 4 ** k);
const AMPLITUDE = Array.from({ length: OCTAVES }, (_, k) => BASE_AMPLITUDE * 2 ** k);
const MARKET_KEY = fnv1a('market');
const FACTOR_WEIGHT = Math.SQRT1_2;
const MAX_SERIES = 512;

/** Value-noise octaves of one series. Keeps the lattice values of the current cells, so a sweep in time order hashes little. */
class Octaves {
  private readonly cell = new Float64Array(OCTAVES).fill(Number.NaN);
  private readonly v0 = new Float64Array(OCTAVES);
  private readonly v1 = new Float64Array(OCTAVES);

  constructor(
    private readonly seed: number,
    private readonly key: number,
  ) {}

  at(tUs: number): number {
    const { cell, v0, v1 } = this;
    let sum = 0;
    for (let k = 0; k < OCTAVES; k++) {
      const period = PERIOD_US[k]!;
      const i = Math.floor(tUs / period);
      if (i !== cell[k]) {
        v0[k] = i === cell[k]! + 1 ? v1[k]! : 2 * unit(this.seed, this.key, k, i) - 1;
        v1[k] = 2 * unit(this.seed, this.key, k, i + 1) - 1;
        cell[k] = i;
      }
      const f = (tUs - i * period) / period;
      const s = f * f * (3 - 2 * f);
      const a = v0[k]!;
      sum += AMPLITUDE[k]! * (a + (v1[k]! - a) * s);
    }
    return sum;
  }
}

/** One octave of value noise in [-1, 1], no cache. */
export function valueNoise(seed: number, key: number, periodUs: number, tUs: number): number {
  const i = Math.floor(tUs / periodUs);
  const f = (tUs - i * periodUs) / periodUs;
  const s = f * f * (3 - 2 * f);
  const a = 2 * unit(seed, key, 99, i) - 1;
  const b = 2 * unit(seed, key, 99, i + 1) - 1;
  return a + (b - a) * s;
}

const YEAR_US = 365 * US_PER_DAY;

export class PriceModel {
  private readonly series = new Map<number, Octaves>();

  constructor(readonly seed: number) {}

  private octaves(key: number): Octaves {
    let o = this.series.get(key);
    if (!o) {
      if (this.series.size >= MAX_SERIES) this.series.clear();
      o = new Octaves(this.seed, key);
      this.series.set(key, o);
    }
    return o;
  }

  /** Natural log of a currency's USD price at tUs. Stablecoins are exactly 1 USD. */
  logUsd(code: string, tUs: number): number {
    if (isStablecoin(code)) return 0;
    const own = this.octaves(fnv1a(code)).at(tUs);
    const market = this.octaves(MARKET_KEY).at(tUs);
    return Math.log(anchorUsd(code)) + FACTOR_WEIGHT * (market + own);
  }

  /** Spot index of BASE/QUOTE, the same on every exchange. */
  index(base: string, quote: string, tUs: number): number {
    return Math.exp(this.logUsd(base, tUs) - this.logUsd(quote, tUs));
  }

  /** Perpetual premium over the index: a slow wobble around +0.01%. */
  premium(base: string, tUs: number): number {
    const key = fnv1a(`${base}:premium`);
    return 0.0001 + 0.00025 * valueNoise(this.seed, key, US_PER_HOUR, tUs) + 0.00025 * valueNoise(this.seed, key ^ 0x5bd1e995, 8 * US_PER_HOUR, tUs);
  }

  /** Static basis of one exchange against the index, within ±0.04%. */
  basis(exchangeId: string, base: string): number {
    return 1 + (unit(this.seed, fnv1a(exchangeId), fnv1a(base), 7) - 0.5) * 0.0008;
  }

  /** Mid price of a market on an exchange at tUs, before rounding to the tick. */
  mid(market: DemoMarket, exchangeId: string, tUs: number): number {
    const index = this.index(market.base, market.quote, tUs) * this.basis(exchangeId, market.base);
    if (market.type === 'spot') return index;
    const premium = this.premium(market.base, tUs);
    if (market.type === 'swap') return index * (1 + premium);
    const years = Math.max(0, (market.expiryUs ?? tUs) - tUs) / YEAR_US;
    return index * Math.exp(0.05 * years + premium);
  }
}
