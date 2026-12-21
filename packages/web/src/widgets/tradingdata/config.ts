import { ChartColumn, ShoppingCart, TrendingUp } from 'lucide';
import { bool, number, oneOf, readConfig, type Schema } from '../config';

export const TABS = [
  { id: 'trades', label: 'Trades', icon: TrendingUp },
  { id: 'positions', label: 'Positions', icon: ChartColumn },
  { id: 'orders', label: 'Orders', icon: ShoppingCart },
] as const;
export type TradingTab = (typeof TABS)[number]['id'];

/** Settings of one User Trading Data widget, saved in its config. */
export interface TradingDataConfig {
  activeTab: TradingTab;
  /** One account's id, or 'all'. */
  accountId: string;
  /** The Orders tab lists recent closed and canceled orders too. */
  showClosedOrders: boolean;
  /** Fills read per account and wallet (10 to 1000). */
  tradesLimit: number;
}

export const TRADING_DATA_DEFAULTS: TradingDataConfig = { activeTab: 'trades', accountId: 'all', showClosedOrders: false, tradesLimit: 100 };

const SCHEMA: Schema<TradingDataConfig> = {
  activeTab: oneOf(TABS.map((t) => t.id)),
  accountId: (raw, fallback) => (typeof raw === 'string' && raw !== '' ? raw : fallback),
  showClosedOrders: bool,
  tradesLimit: (raw, fallback) => {
    const n = number(10, 1000)(raw, fallback);
    return Number.isInteger(n) ? n : fallback;
  },
};

export function readTradingDataConfig(raw: Readonly<Record<string, unknown>> | null | undefined): TradingDataConfig {
  return readConfig(raw, TRADING_DATA_DEFAULTS, SCHEMA);
}

/**
 * The settings a React User Trading Data kept in
 * `user-trading-data-widget-store` ({ activeTab, selectedAccountId,
 * showZeroPositions, showClosedOrders, tradesLimit }) as a config patch.
 * showZeroPositions is dropped: API v2 lists open positions only.
 */
export function legacyTradingDataConfig(settings: unknown): Partial<TradingDataConfig> {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
  const s = settings as Record<string, unknown>;
  const out: Partial<TradingDataConfig> = {};
  if (s.activeTab === 'trades' || s.activeTab === 'positions' || s.activeTab === 'orders') out.activeTab = s.activeTab;
  if (typeof s.selectedAccountId === 'string' && s.selectedAccountId) out.accountId = s.selectedAccountId;
  if (typeof s.showClosedOrders === 'boolean') out.showClosedOrders = s.showClosedOrders;
  if (typeof s.tradesLimit === 'number' && Number.isInteger(s.tradesLimit)) out.tradesLimit = Math.min(1000, Math.max(10, s.tradesLimit));
  return out;
}
