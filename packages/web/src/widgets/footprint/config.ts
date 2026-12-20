import { bool, number, oneOf, readConfig, type Schema } from '../config';

/** Candle lengths of the footprint (React: 5s to 5m), in µs. */
export const FOOTPRINT_TIMEFRAMES = [
  { value: '5s', us: 5_000_000 },
  { value: '15s', us: 15_000_000 },
  { value: '30s', us: 30_000_000 },
  { value: '1m', us: 60_000_000 },
  { value: '5m', us: 300_000_000 },
] as const;
export type FootprintTimeframe = (typeof FOOTPRINT_TIMEFRAMES)[number]['value'];

/** Multipliers of the price step read off the tape. */
export const STEP_MULTIPLIERS = [1, 2, 5, 10] as const;
export type StepMultiplier = (typeof STEP_MULTIPLIERS)[number];

export type FootprintMode = 'numbers' | 'profile';

export interface FootprintConfig {
  timeframe: FootprintTimeframe;
  stepMultiplier: StepMultiplier;
  /** numbers: bid × ask volume per level; profile: a volume profile per candle. */
  mode: FootprintMode;
  /** A side is an imbalance when its volume is at least this many times the diagonal opposite one. */
  imbalanceRatio: number;
  showPOC: boolean;
  showDelta: boolean;
  /** Candles drawn, 1 to 60. */
  maxCandles: number;
}

export const FOOTPRINT_DEFAULTS: FootprintConfig = { timeframe: '1m', stepMultiplier: 1, mode: 'numbers', imbalanceRatio: 3, showPOC: true, showDelta: true, maxCandles: 12 };

const SCHEMA: Schema<FootprintConfig> = {
  timeframe: oneOf<FootprintTimeframe>(FOOTPRINT_TIMEFRAMES.map((t) => t.value)),
  stepMultiplier: oneOf<StepMultiplier>(STEP_MULTIPLIERS),
  mode: oneOf<FootprintMode>(['numbers', 'profile']),
  imbalanceRatio: number(1),
  showPOC: bool,
  showDelta: bool,
  maxCandles: number(1, 60),
};

export function readFootprintConfig(raw: Readonly<Record<string, unknown>> | null | undefined): FootprintConfig {
  return readConfig(raw, FOOTPRINT_DEFAULTS, SCHEMA);
}

export const timeframeUs = (tf: FootprintTimeframe): number => FOOTPRINT_TIMEFRAMES.find((t) => t.value === tf)!.us;
