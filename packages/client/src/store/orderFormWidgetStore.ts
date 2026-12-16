import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { OrderType, TimeInForce } from '../types/orders';
import {
  defaultEntryFactory,
  oneOf,
  sanitizeSettings,
  widgetSettingsPersistOptions,
  type SettingsGuards,
} from './utils/persistedWidgetSettings';

/**
 * Persisted per-widget settings for the Place Order (OrderForm) widget. Kept
 * SEPARATE from placeOrderStore, which holds transient runtime/form state that
 * must NOT survive a reload. This store mirrors the persisted-settings pattern
 * used by userTradingDataWidgetStore.
 */
export interface OrderFormWidgetSettings {
  /** Order type the form opens on. */
  defaultOrderType: OrderType;
  /** Default time-in-force applied to new orders. */
  defaultTimeInForce: TimeInForce;
  /** Show a confirmation step before an order is submitted. */
  confirmBeforeSubmit: boolean;
  /** Default post-only (maker-only) flag for limit orders. */
  postOnly: boolean;
  /** Default reduce-only flag (futures). */
  reduceOnly: boolean;
}

interface OrderFormWidgetState {
  widgetId: string;
  settings: OrderFormWidgetSettings;
}

interface OrderFormWidgetStore {
  widgets: Map<string, OrderFormWidgetState>;
  getWidget: (widgetId: string) => OrderFormWidgetState;
  updateSettings: (widgetId: string, updates: Partial<OrderFormWidgetSettings>) => void;
}

const defaultSettings: OrderFormWidgetSettings = {
  defaultOrderType: 'market',
  defaultTimeInForce: 'GTC',
  confirmBeforeSubmit: false,
  postOnly: false,
  reduceOnly: false,
};

// Record keys make the compiler flag a union member missing here.
const ORDER_TYPES = Object.keys({
  market: 1, limit: 1, stop_loss: 1, take_profit: 1, stop_limit: 1, trailing_stop: 1,
} satisfies Record<OrderType, 1>);
const TIME_IN_FORCE = Object.keys({ GTC: 1, IOC: 1, FOK: 1, DAY: 1 } satisfies Record<TimeInForce, 1>);

const guards: SettingsGuards<OrderFormWidgetSettings> = {
  defaultOrderType: oneOf(...ORDER_TYPES),
  defaultTimeInForce: oneOf(...TIME_IN_FORCE),
};

const defaultWidgetState = defaultEntryFactory(defaultSettings);

export const useOrderFormWidgetStore = create<OrderFormWidgetStore>()(
  persist(
    (set, get) => ({
      widgets: new Map(),

      // A pure read: selectors call it during render (#118).
      getWidget: (widgetId: string) => get().widgets.get(widgetId) ?? defaultWidgetState(widgetId),

      updateSettings: (widgetId: string, updates: Partial<OrderFormWidgetSettings>) => {
        set((state) => {
          const newWidgets = new Map(state.widgets);
          const existing = newWidgets.get(widgetId) ?? defaultWidgetState(widgetId);
          newWidgets.set(widgetId, { widgetId, settings: sanitizeSettings(updates, existing.settings, guards) });
          return { widgets: newWidgets };
        });
      },
    }),
    widgetSettingsPersistOptions<OrderFormWidgetSettings, OrderFormWidgetStore>('order-form-widget-store', defaultSettings, guards)
  )
);
