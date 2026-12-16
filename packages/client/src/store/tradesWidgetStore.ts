import { create } from 'zustand';
import { MarketType } from '@/types/dataProviders';
import type { WidgetLookOverride } from '@/hooks/useWidgetLook';

export type TradesSideFilter = 'all' | 'buy' | 'sell';
export type TradesSortBy = 'timestamp' | 'price' | 'amount';
export type TradesSortOrder = 'asc' | 'desc';

/**
 * Tape filters from the settings drawer. Bounds stay strings so a half-typed
 * number ("0.") survives a re-render; an empty or unparsable bound is ignored.
 */
export interface TradesFilters {
  side: TradesSideFilter;
  minPrice: string;
  maxPrice: string;
  minAmount: string;
  maxAmount: string;
}

export const defaultTradesFilters: TradesFilters = {
  side: 'all',
  minPrice: '',
  maxPrice: '',
  minAmount: '',
  maxAmount: '',
};

/** The drawer's view settings and their defaults; "Reset to Default" restores these. */
export const defaultTradesViewSettings = {
  filters: defaultTradesFilters,
  sortBy: 'timestamp' as TradesSortBy,
  sortOrder: 'desc' as TradesSortOrder,
  autoScroll: true,
};

interface TradesWidgetState {
  isAggregatedTrades: boolean;
  tradesLimit: number;
  isSubscribed: boolean;
  isLoading: boolean;
  error: string | null;
  showTableHeader: boolean;
  showStats: boolean;
  /**
   * Quote-currency value at or above which a print counts as "large". In quote
   * terms rather than base, so one threshold reads the same on BTC and on a
   * meme coin — what a scalper watches for is size in money, not in units.
   */
  largeTradeValue: number;
  /** Emphasize large prints in the tape. */
  highlightLarge: boolean;
  /** Short blip when a large print arrives (off by default). */
  soundOnLarge: boolean;
  /** Merge consecutive prints at the same price and side into one row. */
  mergeSamePrice: boolean;
  /** This widget's own look; unset values follow the active preset. */
  look?: WidgetLookOverride;
  filters: TradesFilters;
  sortBy: TradesSortBy;
  sortOrder: TradesSortOrder;
  /** Keep the newest print in view when the tape is ordered by time. */
  autoScroll: boolean;
}

interface TradesWidgetsStore {
  widgets: Record<string, TradesWidgetState>;
  getWidget: (widgetId: string) => TradesWidgetState;
  updateWidget: (widgetId: string, updates: Partial<TradesWidgetState>) => void;
  removeWidget: (widgetId: string) => void;
}

const defaultTradesState: TradesWidgetState = {
  isAggregatedTrades: true, // По умолчанию используем агрегированные трейды
  tradesLimit: 500,         // По умолчанию 500 трейдов
  isSubscribed: false,
  isLoading: false,
  error: null,
  showTableHeader: false,   // По умолчанию заголовки выключены
  showStats: false,         // По умолчанию статистика выключена
  largeTradeValue: 50000,   // $50k — a size worth looking up from the chart
  highlightLarge: true,
  soundOnLarge: false,
  mergeSamePrice: false,
  ...defaultTradesViewSettings,
};

export const useTradesWidgetsStore = create<TradesWidgetsStore>((set, get) => ({
  widgets: {},
  
  getWidget: (widgetId: string) => {
    const { widgets } = get();
    // Defaults under the saved entry, so state saved before a field existed
    // (or a partial payload from the sync bridge) still reads every field.
    const saved = widgets[widgetId];
    return saved ? { ...defaultTradesState, ...saved } : { ...defaultTradesState };
  },
  
  updateWidget: (widgetId: string, updates: Partial<TradesWidgetState>) => {
    set((state) => ({
      widgets: {
        ...state.widgets,
        [widgetId]: {
          ...defaultTradesState,
          ...state.widgets[widgetId],
          ...updates
        }
      }
    }));
  },
  
  removeWidget: (widgetId: string) => {
    set((state) => {
      const { [widgetId]: removed, ...rest } = state.widgets;
      return { widgets: rest };
    });
  }
})); 