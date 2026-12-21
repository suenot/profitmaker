import { describe, expect, it } from 'vitest';
import { dashboardSchema, groupSchema, widgetSchema } from '@profitmaker/types/contract';
import { toContractEvent } from './mappers';

const ISO = '2026-12-19T10:00:00.123Z';
const base = { action: 'updated' as const, rev: 4, origin: 'page-1' };

describe('toContractEvent', () => {
  it('sends dashboards, widgets and groups as contract objects', () => {
    const dash = toContractEvent({ ...base, domain: 'dashboard', id: 'd1', data: { id: 'd1', title: 'Main', description: null, layout: {}, isDefault: true, createdAt: ISO, updatedAt: ISO } });
    expect(dashboardSchema.parse(dash.data)).toMatchObject({ id: 'd1', is_default: true, updated_ts_us: Date.parse(ISO) * 1000 });
    expect(dash).toMatchObject({ rev: 4, origin: 'page-1', action: 'updated' });

    const widget = toContractEvent({
      ...base,
      domain: 'widget',
      id: 'w1',
      data: {
        id: 'w1', dashboardId: 'd1', type: 'chart', defaultTitle: 'Chart', userTitle: null,
        position: { x: 1, y: 2, width: 300, height: 200, zIndex: 3 }, preCollapsePosition: null, config: {},
        groupId: 'g1', showGroupSelector: true, isVisible: true, isMinimized: false, createdAt: ISO, updatedAt: ISO,
      },
    });
    expect(widgetSchema.parse(widget.data)).toMatchObject({ dashboard_id: 'd1', group_id: 'g1', position: { z_index: 3 } });

    const group = toContractEvent({ ...base, domain: 'group', id: 'g1', data: { id: 'g1', name: 'A', color: '#F44336', tradingPair: 'BTC/USDT', createdAt: ISO, updatedAt: ISO } });
    expect(groupSchema.parse(group.data)).toMatchObject({ trading_pair: 'BTC/USDT', account: null });
  });

  it('keeps settings as key and value, and providers as their id only', () => {
    expect(toContractEvent({ ...base, domain: 'settings', id: 'theme', data: { key: 'theme', value: 'dark' } }).data).toEqual({ key: 'theme', value: 'dark' });
    expect(toContractEvent({ ...base, action: 'deleted' as const, domain: 'settings', id: 'theme', data: { key: 'theme' } }).data).toEqual({ key: 'theme', value: null });
    expect(toContractEvent({ ...base, domain: 'settings', id: 'widget:w1', data: { widgetId: 'w1', settings: { a: 1 } } }).data).toEqual({ widget_id: 'w1', settings: { a: 1 } });
    expect(toContractEvent({ ...base, domain: 'provider', id: 'p1', data: { id: 'p1', config: { apiKey: 'secret' } } }).data).toEqual({ id: 'p1' });
  });
});

describe('toContractEvent: conditional orders', () => {
  it('passes a ConditionalOrder through, so pages see it change live', () => {
    const data = { id: 'c1', status: 'placed', symbol: 'BTC/USDT', order_id: 'o1' };
    expect(toContractEvent({ domain: 'conditional_order', action: 'updated', id: 'c1', data, rev: 3 })).toMatchObject({ data });
  });
});
