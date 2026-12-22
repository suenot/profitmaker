import { ArrowLeftRight, ArrowUpDown, BookOpen, Bug, ChartColumn, ChartLine, ChartPie, Columns3, FileText, Gauge, Globe, Grid3x3, Handshake, Layers, MessageSquareText, Newspaper, Package, Percent, Puzzle, Rows3, Server, Settings, TrendingUp, Wallet, Zap, type IconNode } from 'lucide';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import { moduleWidget, moduleWidgets, type ModuleWidgetEntry } from './moduleRegistry';

/**
 * The built-in widget types (as in the React client's builtinWidgets): what
 * the add menu and the Module Store list. Components come with each widget in
 * Phase 4; until then a frame shows the type.
 */
export type WidgetCategory = 'public' | 'private' | 'diagnostics' | 'system' | 'modules';

export interface WidgetInfo {
  type: string;
  title: string;
  menuLabel?: string;
  description?: string;
  icon: IconNode;
  category: WidgetCategory;
  defaultSize: { width: number; height: number };
  showGroupSelector: boolean;
  /** Has its own settings in the settings drawer (the header shows a settings button). */
  hasSettings?: boolean;
  /** Bound to the transparent group when added (trading and market widgets). */
  needsTransparentGroup?: boolean;
  /** Cannot be switched off (the Module Store). */
  locked?: boolean;
  /** Legacy alias: not listed in the Module Store. */
  hiddenFromStore?: boolean;
  /** Registered in dev builds only. */
  dev?: boolean;
  /** Offered only by a server that says it has this. */
  needs?: 'signals';
}

type Features = RuntimeInfo['features'];
/** Whether the server has what the widget shows. */
export const servedBy = (w: WidgetInfo, features: Features | undefined): boolean => !w.needs || features?.[w.needs] === true;

const w = (info: WidgetInfo) => info;

export const BUILTIN_WIDGETS: readonly WidgetInfo[] = [
  w({ type: 'chart', hasSettings: true, title: 'Chart', description: 'Live OHLCV candlestick chart', icon: ChartLine, category: 'public', defaultSize: { width: 650, height: 330 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'orderbook', hasSettings: true, title: 'Order Book', description: 'Live order book — depth and spread', icon: BookOpen, category: 'public', defaultSize: { width: 500, height: 650 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'trades', hasSettings: true, title: 'Trades', description: 'Live trade feed', icon: ArrowUpDown, category: 'public', defaultSize: { width: 600, height: 550 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'footprint', title: 'Footprint', description: 'Cluster chart: bid/ask volume per price, imbalances, POC', icon: Grid3x3, category: 'public', defaultSize: { width: 820, height: 560 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'heatmap', title: 'Heatmap', description: 'Order-book depth over time, with trades on top', icon: Layers, category: 'public', defaultSize: { width: 760, height: 520 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'assetfeedMentions', title: 'AssetFeed Mentions', description: 'How often the selected coin is talked about, and how bullish the talk is (AssetFeed API key)', icon: MessageSquareText, category: 'public', defaultSize: { width: 420, height: 300 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'news', title: 'News', description: "Headlines about the pair's coin, and crypto, business, regulator and central bank news", icon: Newspaper, category: 'public', defaultSize: { width: 440, height: 520 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'signals', title: 'Signals', description: 'Daily rules on US stocks and indexes: confirmed, getting close, cancelled', icon: Zap, category: 'public', defaultSize: { width: 440, height: 520 }, showGroupSelector: true, needsTransparentGroup: true, needs: 'signals' }),
  w({ type: 'futuresStats', title: 'Futures Stats', description: "Funding rate and countdown, open interest, mark and index price of the pair's perpetual", icon: Percent, category: 'public', defaultSize: { width: 440, height: 400 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'userBalances', hasSettings: true, title: 'User Balances', description: 'Balances across every account, table or pie', icon: Wallet, category: 'private', defaultSize: { width: 700, height: 600 }, showGroupSelector: false }),
  w({ type: 'userTradingData', hasSettings: true, title: 'User Trading Data', description: 'Trades, positions and open orders per account', icon: ChartColumn, category: 'private', defaultSize: { width: 800, height: 650 }, showGroupSelector: false }),
  w({ type: 'dom', hasSettings: true, title: 'DOM Ladder', description: 'Price ladder with click-to-trade and scalper hotkeys', icon: Rows3, category: 'private', defaultSize: { width: 560, height: 700 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'scalper', hasSettings: true, title: 'Scalper', description: 'Cluster, bubbles and DOM on one shared price axis, with click-trading', icon: Columns3, category: 'private', defaultSize: { width: 1200, height: 760 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'leverages', title: 'Leverages', description: 'Leverage per pair, with single and bulk set', icon: Gauge, category: 'private', defaultSize: { width: 780, height: 620 }, showGroupSelector: false }),
  w({ type: 'transfer', title: 'Transfer', description: 'Move funds between the wallets of one exchange account: spot, funding, futures, margin', icon: ArrowLeftRight, category: 'private', defaultSize: { width: 380, height: 420 }, showGroupSelector: false }),
  w({ type: 'deals', title: 'Deals', description: 'Deal tracking built from real trade history', icon: Handshake, category: 'private', defaultSize: { width: 900, height: 600 }, showGroupSelector: false }),
  w({ type: 'orderForm', hasSettings: true, title: 'Place Order', description: 'Place buy/sell orders', icon: FileText, category: 'private', defaultSize: { width: 350, height: 550 }, showGroupSelector: true, needsTransparentGroup: true }),
  w({ type: 'dataProviderSettings', title: 'Data Provider Settings', description: 'Configure data providers', icon: Settings, category: 'diagnostics', defaultSize: { width: 500, height: 450 }, showGroupSelector: false }),
  w({ type: 'dataProviderSetup', title: 'Data Provider Setup', description: 'Initial data-provider setup', icon: Settings, category: 'diagnostics', defaultSize: { width: 500, height: 400 }, showGroupSelector: false }),
  w({ type: 'portfolio', hasSettings: true, title: 'Balance', description: 'Cross-account allocation overview', icon: ChartPie, category: 'system', defaultSize: { width: 800, height: 350 }, showGroupSelector: false }),
  w({ type: 'transactionHistory', title: 'Transaction History', description: 'Exchange ledger grouped by date', icon: FileText, category: 'system', defaultSize: { width: 400, height: 330 }, showGroupSelector: false }),
  w({ type: 'custom', hasSettings: true, title: 'Custom', hiddenFromStore: true, icon: ChartPie, category: 'system', defaultSize: { width: 800, height: 350 }, showGroupSelector: false }),
  w({ type: 'system.moduleStore', title: 'Module Store', description: 'Browse, install and toggle modules', locked: true, icon: Package, category: 'system', defaultSize: { width: 700, height: 550 }, showGroupSelector: false }),
  w({ type: 'system.docs', title: 'API & Agents', description: 'Driving the terminal via REST, CLI and MCP', icon: BookOpen, category: 'system', defaultSize: { width: 760, height: 600 }, showGroupSelector: false }),
  w({ type: 'exchanges', title: 'Exchanges Diagnostic', description: 'Exchange diagnostics', icon: Globe, category: 'diagnostics', defaultSize: { width: 600, height: 500 }, showGroupSelector: false, dev: true }),
  w({ type: 'markets', title: 'Markets Diagnostic', description: 'Market diagnostics', icon: Server, category: 'diagnostics', defaultSize: { width: 500, height: 450 }, showGroupSelector: false, dev: true }),
  w({ type: 'pairs', title: 'Pairs Diagnostic', description: 'Trading-pair diagnostics', icon: TrendingUp, category: 'diagnostics', defaultSize: { width: 650, height: 550 }, showGroupSelector: false, dev: true }),
  w({ type: 'dataProviderDebug', title: 'Data Provider Debug', description: 'Raw provider internals', icon: Bug, category: 'diagnostics', defaultSize: { width: 700, height: 500 }, showGroupSelector: false, dev: true }),
];

/** The legacy camelCase alias of the order book: rendered from saved layouts, not offered in the menu. */
export const ALIASES: Readonly<Record<string, string>> = { orderBook: 'orderbook' };

/** A loaded module's widget as the menu and the frame see it. */
function moduleInfo(e: ModuleWidgetEntry): WidgetInfo {
  return {
    type: e.def.type,
    title: e.def.title,
    ...(e.def.description ? { description: e.def.description } : {}),
    icon: Puzzle,
    category: 'modules',
    defaultSize: e.def.defaultSize,
    showGroupSelector: e.def.showGroupSelector ?? true,
    ...(e.def.settings ? { hasSettings: true } : {}),
  };
}

/** A built-in widget, or a widget of a loaded module (reactive: modules load after the sign-in). */
export function widgetInfo(type: string): WidgetInfo | undefined {
  const t = ALIASES[type] ?? type;
  const builtin = BUILTIN_WIDGETS.find((x) => x.type === t);
  if (builtin) return builtin;
  const m = moduleWidget(t);
  return m ? moduleInfo(m) : undefined;
}

/**
 * The widgets the add menu offers: built-ins of this build (dev-only ones in
 * dev builds) that the server can fill, minus those the user switched off in
 * the Module Store. The locked Module Store is never off.
 */
export function offeredWidgets(opts: { off: readonly string[]; dev: boolean; features?: Features | undefined }): WidgetInfo[] {
  const off = new Set(opts.off);
  const builtins = BUILTIN_WIDGETS.filter((x) => (opts.dev || !x.dev) && servedBy(x, opts.features) && (x.locked || !off.has(x.type)));
  return [...builtins, ...[...moduleWidgets().values()].map(moduleInfo)];
}
