/**
 * Widget types the terminal ships. The state schemas do not restrict a widget
 * to this list: a module adds its own types ('<moduleId>.<widgetName>').
 */
export const BUILTIN_WIDGET_TYPES = ['chart', 'portfolio', 'orderForm', 'transactionHistory', 'custom', 'orderbook', 'trades', 'deals', 'dataProviderSettings', 'dataProviderSetup', 'dataProviderDebug', 'exchanges', 'markets', 'pairs', 'userBalances', 'userTradingData', 'leverages', 'heatmap', 'footprint', 'dom', 'scalper', 'futuresStats', 'assetfeedMentions', 'transfer', 'news', 'signals'] as const;
