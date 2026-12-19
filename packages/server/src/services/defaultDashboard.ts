import type { WorkspaceSeed } from '../db';

const DEFAULT_WIDGETS = [
  {
    type: 'chart',
    defaultTitle: 'Chart',
    position: { x: 0, y: 0, width: 800, height: 500, zIndex: 1 },
    config: {},
  },
  {
    type: 'orderbook',
    defaultTitle: 'Order Book',
    position: { x: 810, y: 0, width: 350, height: 500, zIndex: 2 },
    config: {},
  },
  {
    type: 'trades',
    defaultTitle: 'Trades',
    position: { x: 1170, y: 0, width: 350, height: 500, zIndex: 3 },
    config: {},
  },
  {
    type: 'orderForm',
    defaultTitle: 'Order Form',
    position: { x: 810, y: 510, width: 350, height: 400, zIndex: 4 },
    config: {},
  },
  {
    type: 'userBalances',
    defaultTitle: 'Balances',
    position: { x: 0, y: 510, width: 800, height: 400, zIndex: 5 },
    config: {},
  },
  {
    type: 'userTradingData',
    defaultTitle: 'Trading Data',
    position: { x: 1170, y: 510, width: 350, height: 400, zIndex: 6 },
    config: {},
  },
];

/**
 * A new user's workspace: group, server provider, dashboard, widgets and
 * settings. The repositories insert it in the registration transaction, so a
 * failure part way leaves no half-provisioned account (#92).
 */
export function defaultWorkspace(userId: string): WorkspaceSeed {
  return {
    group: { name: 'Default', color: 'transparent', exchange: 'binance', market: 'spot', tradingPair: 'BTC/USDT' },
    // The browser CCXT path was removed in Stage 2; serverUrl is resolved
    // client-side: VITE_SERVER_URL -> page origin -> localhost.
    provider: {
      id: `primary-server-${userId.slice(0, 8)}`,
      name: 'Primary Server',
      type: 'ccxt-server',
      status: 'connected',
      exchanges: ['*'],
      priority: 1,
      config: { sandbox: false },
    },
    dashboard: {
      title: 'Main Dashboard',
      isDefault: true,
      layout: { gridSize: { width: 1920, height: 1080 }, snapToGrid: true, gridStep: 10 },
    },
    widgets: DEFAULT_WIDGETS.map((w) => ({ ...w, showGroupSelector: true, isVisible: true, isMinimized: false })),
    settings: ({ dashboardId, groupId }) => [
      ['activeDashboardId', dashboardId],
      ['selectedGroupId', groupId],
      ['theme', 'dark'],
      ['dataFetchSettings', { method: 'websocket', restIntervals: { trades: 1000, candles: 5000, orderbook: 500, balance: 30000, ticker: 600000 } }],
    ],
  };
}
