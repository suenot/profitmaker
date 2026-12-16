import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  defaultEntryFactory,
  oneOf,
  sanitizeSettings,
  widgetSettingsPersistOptions,
  type SettingsGuards,
} from './utils/persistedWidgetSettings';

export type UserBalancesDisplayType = 'table' | 'pie';

interface UserBalancesWidgetSettings {
  showTotal: boolean;
  hideSmallAmounts: boolean;
  displayType: UserBalancesDisplayType;
  smallAmountThreshold: number; // USD threshold for small amounts
  /** 'all', or the id of the one account to show (#46). */
  selectedAccountId: string;
  /** Table view: one section per account with its USD subtotal (#46). */
  groupByAccount: boolean;
}

interface UserBalancesWidgetState {
  widgetId: string;
  settings: UserBalancesWidgetSettings;
}

interface UserBalancesWidgetStore {
  widgets: Map<string, UserBalancesWidgetState>;
  getWidget: (widgetId: string) => UserBalancesWidgetState;
  updateWidget: (widgetId: string, updates: Partial<UserBalancesWidgetSettings>) => void;
  setWidgetSettings: (widgetId: string, settings: Partial<UserBalancesWidgetSettings>) => void;
}

const defaultSettings: UserBalancesWidgetSettings = {
  showTotal: true,
  hideSmallAmounts: false,
  displayType: 'table',
  smallAmountThreshold: 1.0, // Hide amounts less than $1
  selectedAccountId: 'all',
  groupByAccount: false,
};

const guards: SettingsGuards<UserBalancesWidgetSettings> = {
  displayType: oneOf(...Object.keys({ table: 1, pie: 1 } satisfies Record<UserBalancesDisplayType, 1>)),
  smallAmountThreshold: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  selectedAccountId: (v) => typeof v === 'string' && v !== '',
};

const defaultWidgetState = defaultEntryFactory(defaultSettings);

export const useUserBalancesWidgetStore = create<UserBalancesWidgetStore>()(
  persist(
    (set, get) => ({
      widgets: new Map(),
      
      // A pure read: components call it during render (#118).
      getWidget: (widgetId: string) => get().widgets.get(widgetId) ?? defaultWidgetState(widgetId),
      
      updateWidget: (widgetId: string, updates: Partial<UserBalancesWidgetSettings>) => {
        set(state => {
          const newWidgets = new Map(state.widgets);
          const existing = newWidgets.get(widgetId) ?? defaultWidgetState(widgetId);
          // Validated: updates also arrive untyped from the sync bridge.
          newWidgets.set(widgetId, { widgetId, settings: sanitizeSettings(updates, existing.settings, guards) });
          return { widgets: newWidgets };
        });
      },
      
      setWidgetSettings: (widgetId: string, settings: Partial<UserBalancesWidgetSettings>) => {
        get().updateWidget(widgetId, settings);
      }
    }),
    widgetSettingsPersistOptions<UserBalancesWidgetSettings, UserBalancesWidgetStore>(
      'user-balances-widget-store',
      defaultSettings,
      guards,
    )
  )
); 