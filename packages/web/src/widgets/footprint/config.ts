import { FOOTPRINT_MAX_BARS, FOOTPRINT_TIMEFRAMES, type FootprintTimeframe } from '@profitmaker/types/contract';
import { bool, number, oneOf, readConfig, type Schema } from '../config';

/** Multipliers of the price step read off the bars. */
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
  /** …and at least this many percent of the candle's volume, so a thin cell beside an empty one is not marked. */
  imbalanceMinShare: number;
  showPOC: boolean;
  showDelta: boolean;
  /** Candles drawn, 1 to 60. */
  maxCandles: number;
}

export const FOOTPRINT_DEFAULTS: FootprintConfig = { timeframe: '1m', stepMultiplier: 1, mode: 'numbers', imbalanceRatio: 3, imbalanceMinShare: 3, showPOC: true, showDelta: true, maxCandles: 12 };

const SCHEMA: Schema<FootprintConfig> = {
  timeframe: oneOf<FootprintTimeframe>(FOOTPRINT_TIMEFRAMES),
  stepMultiplier: oneOf<StepMultiplier>(STEP_MULTIPLIERS),
  mode: oneOf<FootprintMode>(['numbers', 'profile']),
  imbalanceRatio: number(1),
  imbalanceMinShare: number(0, 100),
  showPOC: bool,
  showDelta: bool,
  maxCandles: number(1, FOOTPRINT_MAX_BARS),
};

export function readFootprintConfig(raw: Readonly<Record<string, unknown>> | null | undefined): FootprintConfig {
  return readConfig(raw, FOOTPRINT_DEFAULTS, SCHEMA);
}
