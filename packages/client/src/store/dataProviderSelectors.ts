import { useShallow } from 'zustand/react/shallow';
import { useDataProviderStore } from './dataProviderStore';
import type { DataProviderStore } from './types';
import type {
  ActiveSubscription,
  Candle,
  ExchangeBalances,
  MarketType,
  OrderBook,
  Ticker,
  Timeframe,
  Trade,
  WalletType,
} from '../types/dataProviders';

// Selector hooks for the data-provider store (#73).
//
// The store is written on every market-data tick of every subscription, so a
// component that calls useDataProviderStore() with no selector re-renders on
// each tick of ANY symbol. Components read the store through these hooks
// instead: actions and settings through useDataProviderPick (shallow compare,
// actions never change), market data through the slice hooks, which return the
// exact object immer keeps for one exchange/market/symbol — a tick on another
// symbol leaves that reference untouched, so the component does not re-render.
//
// Empty results are module constants: a fresh [] per call would look like a
// change on every store write and loop useSyncExternalStore.

const EMPTY_CANDLES: Candle[] = [];
const EMPTY_TRADES: Trade[] = [];

type TickerEntry = Ticker & { lastUpdate: number };
type BalanceMap = DataProviderStore['marketData']['balance'];

/** Picks store fields by name; re-renders only when one of them changes. */
export function useDataProviderPick<K extends keyof DataProviderStore>(...keys: K[]): Pick<DataProviderStore, K> {
  return useDataProviderStore(
    useShallow((state: DataProviderStore) => {
      const picked = {} as Pick<DataProviderStore, K>;
      for (const key of keys) picked[key] = state[key];
      return picked;
    }),
  );
}

export function useCandlesSlice(
  exchange: string,
  symbol: string,
  timeframe: Timeframe = '1m',
  market: MarketType = 'spot',
): Candle[] {
  return useDataProviderStore(
    (state) => state.marketData.candles[exchange]?.[market]?.[symbol]?.[timeframe] ?? EMPTY_CANDLES,
  );
}

export function useTradesSlice(exchange: string, symbol: string, market: MarketType = 'spot'): Trade[] {
  return useDataProviderStore((state) => state.marketData.trades[exchange]?.[market]?.[symbol] ?? EMPTY_TRADES);
}

export function useOrderBookSlice(exchange: string, symbol: string, market: MarketType = 'spot'): OrderBook | null {
  return useDataProviderStore((state) => state.marketData.orderbook[exchange]?.[market]?.[symbol] ?? null);
}

/** The stored ticker with its cache timestamp; null when none is stored. */
export function useTickerSlice(exchange: string, symbol: string, market: MarketType = 'spot'): TickerEntry | null {
  return useDataProviderStore((state) => state.marketData.ticker[exchange]?.[market]?.[symbol] ?? null);
}

export function useBalanceSlice(accountId: string, walletType: WalletType = 'trading'): ExchangeBalances | null {
  return useDataProviderStore((state) => state.marketData.balance[accountId]?.[walletType] ?? null);
}

/** Every stored balance, [accountId][walletType]; changes only on balance writes. */
export function useBalanceMap(): BalanceMap {
  return useDataProviderStore((state) => state.marketData.balance);
}

/**
 * The subscription list, as getActiveSubscriptionsList() returns it. Changes
 * when a subscription is added, removed or edited; lastUpdate is written at
 * most once a second (see dataActions), so ticks do not churn it.
 */
export function useActiveSubscriptions(): ActiveSubscription[] {
  return useDataProviderStore(useShallow((state) => Object.values(state.activeSubscriptions)));
}

export function useActiveSubscription(subscriptionKey: string): ActiveSubscription | undefined {
  return useDataProviderStore((state) => state.activeSubscriptions[subscriptionKey]);
}
