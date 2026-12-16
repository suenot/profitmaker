// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { reviveWidgetEntries, sanitizeSettings, oneOf, WIDGET_SETTINGS_VERSION } from './persistedWidgetSettings';
import { useOrderFormWidgetStore } from '../orderFormWidgetStore';
import { useUserTradingDataWidgetStore } from '../userTradingDataWidgetStore';
import { useUserBalancesWidgetStore } from '../userBalancesWidgetStore';

const defaults = { mode: 'a' as 'a' | 'b', count: 1, on: false };

describe('sanitizeSettings', () => {
  it('keeps valid values and falls back per key for missing, mistyped or non-finite ones', () => {
    expect(sanitizeSettings({ mode: 'b', count: 'x', extra: 1 }, defaults, { mode: oneOf('a', 'b') })).toEqual({
      mode: 'b',
      count: 1,
      on: false,
    });
    expect(sanitizeSettings({ mode: 'c', count: Number.NaN, on: true }, defaults, { mode: oneOf('a', 'b') })).toEqual({
      mode: 'a',
      count: 1,
      on: true,
    });
    expect(sanitizeSettings(null, defaults)).toEqual(defaults);
    expect(sanitizeSettings([1, 2], defaults)).toEqual(defaults);
  });
});

describe('reviveWidgetEntries', () => {
  it('drops malformed pairs and fills missing settings from defaults', () => {
    const revived = reviveWidgetEntries(
      [['w1', { widgetId: 'w1', settings: { count: 5 } }], ['w2', null], 'junk', [7, {}], ['', {}], ['w3', {}]],
      defaults,
    );
    expect([...revived.keys()]).toEqual(['w1', 'w3']);
    expect(revived.get('w1')).toEqual({ widgetId: 'w1', settings: { mode: 'a', count: 5, on: false } });
    expect(revived.get('w3')?.settings).toEqual(defaults);
    expect(reviveWidgetEntries({ not: 'an array' }, defaults).size).toBe(0);
  });
});

describe('persisted widget settings stores (#118)', () => {
  beforeEach(() => localStorage.clear());

  it('rehydrates a v0 payload with defaults for fields added later and without malformed entries', async () => {
    localStorage.setItem(
      'order-form-widget-store',
      JSON.stringify({
        version: 0,
        state: {
          widgets: [
            ['w1', { widgetId: 'w1', settings: { defaultOrderType: 'limit', defaultTimeInForce: 'XYZ' } }],
            ['w2', null],
          ],
        },
      }),
    );
    await useOrderFormWidgetStore.persist.rehydrate();
    const { widgets, getWidget } = useOrderFormWidgetStore.getState();
    expect([...widgets.keys()]).toEqual(['w1']);
    expect(getWidget('w1').settings).toEqual({
      defaultOrderType: 'limit',
      defaultTimeInForce: 'GTC',
      confirmBeforeSubmit: false,
      postOnly: false,
      reduceOnly: false,
    });
  });

  it('reads an unknown widget without writing state, returning the same object each time', () => {
    const before = useUserBalancesWidgetStore.getState();
    const first = before.getWidget('fresh');
    expect(useUserBalancesWidgetStore.getState()).toBe(before);
    expect(before.getWidget('fresh')).toBe(first);
    expect(first.settings.displayType).toBe('table');
  });

  it('ignores invalid values in updates, such as an untyped payload from the sync bridge', () => {
    const store = useUserTradingDataWidgetStore.getState();
    store.setWidgetSettings('w', { tradesLimit: -5, activeTab: 'bogus', showZeroPositions: true } as never);
    expect(useUserTradingDataWidgetStore.getState().getWidget('w').settings).toEqual({
      activeTab: 'trades',
      selectedAccountId: 'all',
      showZeroPositions: true,
      showClosedOrders: false,
      tradesLimit: 100,
    });
    const saved = JSON.parse(localStorage.getItem('user-trading-data-widget-store') ?? '{}');
    expect(saved.version).toBe(WIDGET_SETTINGS_VERSION);
    expect(saved.state.widgets[0][0]).toBe('w');
  });
});
