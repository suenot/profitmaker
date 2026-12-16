import { create } from 'zustand';
import type { WidgetLookOverride } from '@/hooks/useWidgetLook';

export type OrderBookView = 'book' | 'depth';

interface OrderBookWidgetState {
  exchange: string;
  symbol: string;
  market: string;
  displayDepth: number;
  showCumulative: boolean;
  priceDecimals: number;
  amountDecimals: number;
  /** Price grouping in ticks of the instrument; 1 shows the raw book (#43). */
  groupMultiplier: number;
  /** Ladder of levels, or the cumulative depth chart (#44). */
  view: OrderBookView;
  isSubscribed: boolean;
  isLoading: boolean;
  error: string | null;
  /** This widget's own look; unset values follow the active preset. */
  look?: WidgetLookOverride;
}

interface OrderBookWidgetsStore {
  widgets: Record<string, OrderBookWidgetState>;
  getWidget: (widgetId: string) => OrderBookWidgetState;
  updateWidget: (widgetId: string, updates: Partial<OrderBookWidgetState>) => void;
  removeWidget: (widgetId: string) => void;
  setWidgetSettings: (widgetId: string, settings: {
    exchange: string;
    symbol: string;
    market: string;
    displayDepth: number;
    showCumulative: boolean;
    priceDecimals: number;
    amountDecimals: number;
    groupMultiplier?: number;
    view?: OrderBookView;
  }) => void;
}

const defaultOrderBookState: OrderBookWidgetState = {
  exchange: 'binance',
  symbol: 'BTC/USDT',
  market: 'spot',
  displayDepth: 10,
  showCumulative: true,
  priceDecimals: 2,
  amountDecimals: 4,
  groupMultiplier: 1,
  view: 'book',
  isSubscribed: false,
  isLoading: false,
  error: null,
};

export const useOrderBookWidgetsStore = create<OrderBookWidgetsStore>((set, get) => ({
  widgets: {},
  
  getWidget: (widgetId: string) => {
    const { widgets } = get();
    return widgets[widgetId] || { ...defaultOrderBookState };
  },
  
  updateWidget: (widgetId: string, updates: Partial<OrderBookWidgetState>) => {
    set((state) => ({
      widgets: {
        ...state.widgets,
        [widgetId]: {
          ...state.widgets[widgetId] || defaultOrderBookState,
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
  },
  
  setWidgetSettings: (widgetId: string, settings) => {
    set((state) => ({
      widgets: {
        ...state.widgets,
        [widgetId]: {
          ...state.widgets[widgetId] || defaultOrderBookState,
          ...settings
        }
      }
    }));
  }
})); 