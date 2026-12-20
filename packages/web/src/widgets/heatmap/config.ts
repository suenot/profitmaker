import { bool, oneOf, readConfig, type Schema } from '../config';

/** Sampling intervals of the book, in ms. */
export const SAMPLE_OPTIONS = [250, 500, 1000, 2000] as const;
export type SampleMs = (typeof SAMPLE_OPTIONS)[number];

export type ColorScale = 'side' | 'heat' | 'mono';
export const COLOR_SCALES: readonly ColorScale[] = ['side', 'heat', 'mono'];

export interface HeatmapConfig {
  sampleMs: SampleMs;
  colorScale: ColorScale;
  showTrades: boolean;
  /** The live depth histogram over the newest columns (off: it covers them). */
  showDepth: boolean;
}

export const HEATMAP_DEFAULTS: HeatmapConfig = { sampleMs: 500, colorScale: 'side', showTrades: true, showDepth: false };

const SCHEMA: Schema<HeatmapConfig> = {
  sampleMs: oneOf<SampleMs>(SAMPLE_OPTIONS),
  colorScale: oneOf<ColorScale>(COLOR_SCALES),
  showTrades: bool,
  showDepth: bool,
};

export function readHeatmapConfig(raw: Readonly<Record<string, unknown>> | null | undefined): HeatmapConfig {
  return readConfig(raw, HEATMAP_DEFAULTS, SCHEMA);
}

export const sampleLabel = (ms: number): string => (ms < 1000 ? `${ms}ms` : `${ms / 1000}s`);
