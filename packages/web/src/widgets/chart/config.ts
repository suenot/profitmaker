import { TIMEFRAMES, type Timeframe } from '@profitmaker/types/contract';
import { bool, oneOf, readConfig, type Reader, type Schema } from '../config';
import { INDICATOR_IDS, type IndicatorId } from './indicators';

/** The library that draws the chart. */
export type ChartEngine = 'nightvision' | 'lightweight';

export const CHART_ENGINES: readonly { value: ChartEngine; label: string }[] = [
  { value: 'nightvision', label: 'NightVision' },
  { value: 'lightweight', label: 'TradingView Lightweight Charts' },
];

export const CHART_TIMEFRAMES: readonly Timeframe[] = TIMEFRAMES;

export interface ChartConfig {
  timeframe: Timeframe;
  engine: ChartEngine;
  /** Indicators drawn on the chart, in catalog order. */
  indicators: IndicatorId[];
  /** Headlines about the pair's coin, marked at the candle they were published in. */
  news: boolean;
  /** Signals of the rules on the pair's US ticker, marked at the close they were read at. */
  signals: boolean;
}

export const CHART_DEFAULTS: ChartConfig = { timeframe: '1h', engine: 'nightvision', indicators: [], news: false, signals: false };

/** A saved list of indicator ids: known ids in catalog order, each once. */
const indicatorList: Reader<IndicatorId[]> = (raw, fallback) =>
  Array.isArray(raw) ? INDICATOR_IDS.filter((id) => raw.includes(id)) : fallback;

const SCHEMA: Schema<ChartConfig> = {
  timeframe: oneOf<Timeframe>(TIMEFRAMES),
  engine: oneOf<ChartEngine>(CHART_ENGINES.map((e) => e.value)),
  indicators: indicatorList,
  news: bool,
  signals: bool,
};

export function readChartConfig(raw: Readonly<Record<string, unknown>> | null | undefined): ChartConfig {
  return readConfig(raw, CHART_DEFAULTS, SCHEMA);
}

/** The indicator list with one indicator switched on or off, in catalog order. */
export function toggleIndicator(list: readonly IndicatorId[], id: IndicatorId, on: boolean): IndicatorId[] {
  return INDICATOR_IDS.filter((x) => (x === id ? on : list.includes(x)));
}
