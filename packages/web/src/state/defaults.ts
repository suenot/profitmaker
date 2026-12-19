import type { DashboardWithWidgets, Group, TsUs, Widget } from '@profitmaker/types/contract';
import { randomId } from '../lib/ids';
import { nowUs } from '../lib/time';
import type { Stores } from './stores';

/**
 * What a new user starts with, as in the React client: the "Main Dashboard"
 * with Balance, Place Order, Chart and Transaction History
 * (dashboardStore.createDefaultDashboard), and the transparent group with a
 * public instrument plus seven color groups (groupStore.initializeDefaultGroups).
 * Ids are local until the bus imports them into an empty server.
 */

const LOCAL = 'local-';

const DEFAULT_WIDGETS: ReadonlyArray<{ type: string; title: string; x: number; y: number; width: number; height: number }> = [
  { type: 'portfolio', title: 'Balance', x: 20, y: 80, width: 800, height: 350 },
  { type: 'orderForm', title: 'Place Order', x: 840, y: 80, width: 350, height: 550 },
  { type: 'chart', title: 'Chart', x: 20, y: 450, width: 650, height: 330 },
  { type: 'transactionHistory', title: 'Transaction History', x: 690, y: 450, width: 400, height: 330 },
];

export function defaultDashboard(now: TsUs = nowUs()): DashboardWithWidgets {
  const id = randomId(LOCAL);
  const widgets: Widget[] = DEFAULT_WIDGETS.map((w, i) => ({
    id: randomId(LOCAL),
    dashboard_id: id,
    type: w.type,
    default_title: w.title,
    user_title: null,
    position: { x: w.x, y: w.y, width: w.width, height: w.height, z_index: i + 1 },
    pre_collapse_position: null,
    config: {},
    group_id: null,
    show_group_selector: true,
    is_visible: true,
    is_minimized: false,
    created_ts_us: now,
    updated_ts_us: now,
  }));
  return {
    id,
    title: 'Main Dashboard',
    description: 'Default trading dashboard',
    is_default: true,
    layout: { gridSize: { width: 1920, height: 1080 }, snapToGrid: true, gridStep: 10 },
    created_ts_us: now,
    updated_ts_us: now,
    widgets,
  };
}

const COLOR_GROUPS: ReadonlyArray<readonly [name: string, color: string]> = [
  ['Cyan', '#00BCD4'],
  ['Red', '#F44336'],
  ['Purple', '#9C27B0'],
  ['Blue', '#2196F3'],
  ['Green', '#4CAF50'],
  ['Orange', '#FF9800'],
  ['Pink', '#E91E63'],
];

export function defaultGroups(now: TsUs = nowUs()): Group[] {
  const group = (name: string, color: string, instrument?: { exchange: string; market: string; trading_pair: string }): Group => ({
    id: randomId(LOCAL),
    name,
    color,
    // Only the public half of the instrument: no account until the user connects one.
    trading_pair: instrument?.trading_pair ?? null,
    account: null,
    exchange: instrument?.exchange ?? null,
    market: instrument?.market ?? null,
    description: null,
    created_ts_us: now,
    updated_ts_us: now,
  });
  return [group('Transparent', 'transparent', { exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }), ...COLOR_GROUPS.map(([n, c]) => group(n, c))];
}

/** Seeds an empty workspace and an empty group list; returns what it seeded. */
export function seedDefaults(stores: Pick<Stores, 'workspace' | 'groups'>, now: TsUs = nowUs()): { dashboard: boolean; groups: boolean } {
  const seeded = { dashboard: false, groups: false };
  if (stores.workspace.state.dashboards.length === 0) {
    stores.workspace.setAll([defaultDashboard(now)]);
    seeded.dashboard = true;
  }
  if (stores.groups.state.groups.length === 0) {
    stores.groups.setAll(defaultGroups(now));
    seeded.groups = true;
  }
  return seeded;
}
