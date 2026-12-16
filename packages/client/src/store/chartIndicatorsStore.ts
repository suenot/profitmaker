import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { INDICATOR_IDS, type IndicatorId } from '../lib/indicators';
import {
  defaultEntryFactory,
  sanitizeSettings,
  widgetSettingsPersistOptions,
} from './utils/persistedWidgetSettings';

/** Which indicators each Chart widget draws (#48), saved in this browser. */
export type ChartIndicatorSettings = Record<IndicatorId, boolean>;

interface ChartIndicatorsEntry {
  widgetId: string;
  settings: ChartIndicatorSettings;
}

interface ChartIndicatorsStore {
  widgets: Map<string, ChartIndicatorsEntry>;
  getWidget: (widgetId: string) => ChartIndicatorsEntry;
  setIndicator: (widgetId: string, id: IndicatorId, on: boolean) => void;
}

const defaultSettings = Object.fromEntries(INDICATOR_IDS.map((id) => [id, false])) as ChartIndicatorSettings;

const defaultEntry = defaultEntryFactory(defaultSettings);

/** Enabled ids in catalog order. */
export const enabledIndicators = (settings: ChartIndicatorSettings): IndicatorId[] =>
  INDICATOR_IDS.filter((id) => settings[id]);

export const useChartIndicatorsStore = create<ChartIndicatorsStore>()(
  persist(
    (set, get) => ({
      widgets: new Map(),

      // A pure read: selectors call it during render.
      getWidget: (widgetId) => get().widgets.get(widgetId) ?? defaultEntry(widgetId),

      setIndicator: (widgetId, id, on) => {
        set((state) => {
          const widgets = new Map(state.widgets);
          const existing = widgets.get(widgetId) ?? defaultEntry(widgetId);
          widgets.set(widgetId, { widgetId, settings: sanitizeSettings({ [id]: on }, existing.settings) });
          return { widgets };
        });
      },
    }),
    widgetSettingsPersistOptions<ChartIndicatorSettings, ChartIndicatorsStore>('chart-indicators-store', defaultSettings),
  ),
);
