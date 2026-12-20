import type { Accessor } from 'solid-js';
import type { Candle } from '@profitmaker/types/contract';
import type { IndicatorId } from './indicators';

/**
 * What a chart engine (NightVision, Lightweight Charts) gets from the Chart
 * widget. An engine is mounted per instrument, timeframe, time zone and
 * theme, so those are plain values; candles and indicators change while it
 * is mounted.
 */
export interface ChartEngineProps {
  /** Oldest first; the last one may still be open. */
  candles: Accessor<readonly Candle[]>;
  indicators: Accessor<readonly IndicatorId[]>;
  /** Legend name of the candles. */
  title: string;
  /** The terminal time zone (prefs.tz). */
  tz: string;
  /** The view reached the oldest loaded candles. */
  onNeedEarlier: () => void;
}

/** Load older candles when the view comes this close to the oldest one (share of the visible range). */
export const EARLIER_BUFFER = 0.2;
