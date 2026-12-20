import { describe, expect, it } from 'vitest';
import { flush } from 'solid-js';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { defaultDashboard, defaultGroups, seedDefaults } from './defaults';
import { createStores } from './stores';

const T = 1 as never;

describe('defaults of a new user', () => {
  it('is the React client default dashboard: four widgets at their places, stacked in order', () => {
    const d = defaultDashboard(T);
    expect(d.title).toBe('Main Dashboard');
    expect(d.is_default).toBe(true);
    expect(d.widgets.map((w) => [w.type, w.default_title, w.position.x, w.position.y, w.position.width, w.position.height, w.position.z_index])).toEqual([
      ['portfolio', 'Balance', 20, 80, 800, 350, 1],
      ['orderForm', 'Place Order', 840, 80, 350, 550, 2],
      ['chart', 'Chart', 20, 450, 650, 330, 3],
      ['transactionHistory', 'Transaction History', 690, 450, 400, 330, 4],
    ]);
    expect(d.widgets.every((w) => w.dashboard_id === d.id && w.group_id === null && w.id.startsWith('local-'))).toBe(true);
  });

  it('seeds the transparent group with a public instrument only, and seven color groups', () => {
    const groups = defaultGroups(T);
    expect(groups.map((g) => [g.name, g.color])).toEqual([
      ['Transparent', 'transparent'],
      ['Cyan', '#00BCD4'],
      ['Red', '#F44336'],
      ['Purple', '#9C27B0'],
      ['Blue', '#2196F3'],
      ['Green', '#4CAF50'],
      ['Orange', '#FF9800'],
      ['Pink', '#E91E63'],
    ]);
    expect(groups[0]).toMatchObject({ exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT', account: null });
  });

  it('seeds only what is empty, and selects the transparent group', () => {
    const stores = createStores(createDocHost({ backend: memoryBackend() }));
    expect(seedDefaults(stores, T)).toEqual({ dashboard: true, groups: true });
    flush();
    expect(stores.workspace.active()?.title).toBe('Main Dashboard');
    expect(stores.groups.get(stores.groups.state.selected_group_id)?.color).toBe('transparent');
    expect(seedDefaults(stores, T)).toEqual({ dashboard: false, groups: false });
  });
});
