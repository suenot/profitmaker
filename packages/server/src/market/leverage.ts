import type { LeverageMarket as V1LeverageMarket, LeverageSetting as V1LeverageSetting } from '@profitmaker/types';
import type { LeverageMarket, LeverageSetting } from '@profitmaker/types/contract';

/** Default pause between two leverage writes; a provider can set its own (leverageWriteDelayMs). */
export const LEVERAGE_WRITE_DELAY_MS = 100;

const n = (v: number | undefined): number | null => (v === undefined || !Number.isFinite(v) ? null : v);

export function toLeverageMarket(m: V1LeverageMarket): LeverageMarket {
  return { symbol: m.symbol, market_type: m.marketType, min_leverage: n(m.minLeverage), max_leverage: n(m.maxLeverage) };
}

export function toLeverageSetting(s: V1LeverageSetting): LeverageSetting {
  const mode = typeof s.marginMode === 'string' ? s.marginMode.toLowerCase() : '';
  return {
    symbol: s.symbol,
    leverage: n(s.leverage),
    long_leverage: n(s.longLeverage),
    short_leverage: n(s.shortLeverage),
    margin_mode: mode === 'cross' || mode === 'isolated' ? mode : null,
    source: s.source,
  };
}
