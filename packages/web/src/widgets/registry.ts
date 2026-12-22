import { lazy, type Component } from 'solid-js';
import { ALIASES } from './catalog';
import { moduleWidget } from './moduleRegistry';
import type { WidgetEnv } from './env';
import { OrderBookHeaderActions } from './orderbook/HeaderActions';

/** A ported widget: its body, its settings panel and extra header buttons. */
export interface WidgetModule {
  Body: Component<WidgetEnv>;
  Settings?: Component<WidgetEnv>;
  HeaderActions?: Component<WidgetEnv>;
}

const PORTFOLIO: WidgetModule = {
  Body: lazy(() => import('./portfolio/Portfolio')),
  Settings: lazy(() => import('./portfolio/PortfolioSettings')),
};

/**
 * The widgets ported so far. Bodies and settings load on first use, one build
 * chunk each; header actions are a few buttons and come with the shell.
 * A catalog type without an entry here is still a placeholder (Phase 4).
 */
const MODULES: Readonly<Record<string, WidgetModule>> = {
  orderbook: {
    Body: lazy(() => import('./orderbook/OrderBook')),
    Settings: lazy(() => import('./orderbook/OrderBookSettings')),
    HeaderActions: OrderBookHeaderActions,
  },
  trades: {
    Body: lazy(() => import('./trades/Trades')),
    Settings: lazy(() => import('./trades/TradesSettings')),
  },
  chart: {
    Body: lazy(() => import('./chart/Chart')),
    Settings: lazy(() => import('./chart/ChartSettings')),
  },
  futuresStats: { Body: lazy(() => import('./futures/FuturesStats')) },
  news: { Body: lazy(() => import('./news/News')) },
  signals: { Body: lazy(() => import('./signals/Signals')) },
  dom: {
    Body: lazy(() => import('./dom/DomLadder')),
    Settings: lazy(() => import('./dom/DomSettings')),
  },
  scalper: {
    Body: lazy(() => import('./scalper/Scalper')),
    Settings: lazy(() => import('./scalper/ScalperSettings')),
  },
  orderForm: {
    Body: lazy(() => import('./orderform/OrderForm')),
    Settings: lazy(() => import('./orderform/OrderFormSettings')),
  },
  portfolio: PORTFOLIO,
  // The React client draws the legacy "custom" type as the Balance widget.
  custom: PORTFOLIO,
  transactionHistory: { Body: lazy(() => import('./transactions/TransactionHistory')) },
  deals: { Body: lazy(() => import('./deals/Deals')) },
  transfer: { Body: lazy(() => import('./transfer/Transfer')) },
  leverages: { Body: lazy(() => import('./leverages/Leverages')) },
  'system.moduleStore': { Body: lazy(() => import('./modules/ModuleStore')) },
  'system.docs': { Body: lazy(() => import('./docs/Docs')) },
  dataProviderSettings: { Body: lazy(() => import('./datasource/Settings')) },
  dataProviderSetup: { Body: lazy(() => import('./datasource/Setup')) },
  dataProviderDebug: { Body: lazy(() => import('./datasource/Debug')) },
  userBalances: {
    Body: lazy(() => import('./userbalances/UserBalances')),
    Settings: lazy(() => import('./userbalances/UserBalancesSettings')),
  },
  userTradingData: {
    Body: lazy(() => import('./tradingdata/TradingData')),
    Settings: lazy(() => import('./tradingdata/TradingDataSettings')),
  },
  footprint: { Body: lazy(() => import('./footprint/Footprint')) },
  heatmap: { Body: lazy(() => import('./heatmap/Heatmap')) },
  assetfeedMentions: { Body: lazy(() => import('./assetfeed/AssetFeedMentions')) },
  // Diagnostics exist in dev builds only (catalog `dev`): a saved dashboard
  // can still hold one, and a production build draws its placeholder.
  ...(import.meta.env.DEV
    ? {
        exchanges: { Body: lazy(() => import('./diagnostics/Exchanges')) },
        markets: { Body: lazy(() => import('./diagnostics/Markets')) },
        pairs: { Body: lazy(() => import('./diagnostics/Pairs')) },
      }
    : {}),
};

/** The body of every module widget (SDK 2): it mounts the module's definition; the settings panel likewise. */
const MODULE_BODY = lazy(() => import('./module/ModuleWidget'));
const MODULE_SETTINGS = lazy(() => import('./module/ModuleSettings'));
const MODULE_WIDGET: WidgetModule = { Body: MODULE_BODY };
const MODULE_WIDGET_WITH_SETTINGS: WidgetModule = { Body: MODULE_BODY, Settings: MODULE_SETTINGS };

export function widgetModule(type: string): WidgetModule | undefined {
  const t = ALIASES[type] ?? type;
  const m = moduleWidget(t);
  return MODULES[t] ?? (m ? (m.def.settings ? MODULE_WIDGET_WITH_SETTINGS : MODULE_WIDGET) : undefined);
}

/** Types with a ported body (tests, diagnostics). */
export const PORTED_TYPES: readonly string[] = Object.keys(MODULES);
