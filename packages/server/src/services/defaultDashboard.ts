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
 * A new user's workspace: a group, a dashboard and its widgets. The
 * repositories insert it in the registration transaction, so a failure part
 * way leaves no half-provisioned account (#92).
 */
export const defaultWorkspace: WorkspaceSeed = {
  group: { name: 'Default', color: 'transparent', exchange: 'binance', market: 'spot', tradingPair: 'BTC/USDT' },
  dashboard: {
    title: 'Main Dashboard',
    isDefault: true,
    layout: { gridSize: { width: 1920, height: 1080 }, snapToGrid: true, gridStep: 10 },
  },
  widgets: DEFAULT_WIDGETS.map((w) => ({ ...w, showGroupSelector: true, isVisible: true, isMinimized: false })),
};
