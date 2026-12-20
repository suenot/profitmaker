import { number, readConfig, type Schema } from '../config';

/** Settings of one Balance widget, saved in its config. */
export interface PortfolioConfig {
  /** Assets worth less than this many USD are hidden from the table (0 shows all). */
  minUsd: number;
}

export const PORTFOLIO_DEFAULTS: PortfolioConfig = { minUsd: 0 };

const SCHEMA: Schema<PortfolioConfig> = { minUsd: number(0, 1e12) };

export function readPortfolioConfig(raw: Readonly<Record<string, unknown>> | null | undefined): PortfolioConfig {
  return readConfig(raw, PORTFOLIO_DEFAULTS, SCHEMA);
}
