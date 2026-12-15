import type { StateCreator } from 'zustand';
import type { DataProviderStore } from '../types';
import type { DataProvider, DataType, Timeframe, MarketType, WalletType } from '../../types/dataProviders';
import { useUserStore } from '../userStore';
import type { AccountRef } from '@profitmaker/types';
import { getOHLCVLimit, getTradesLimit, logExchangeLimits } from '../../utils/exchangeLimits';

/**
 * Resolve a market-data instance (server proxy) for a provider. Stage 2 makes the
 * ccxt-server the only data path, so every fetch goes through the provider's
 * server-side instance rather than a browser CCXT object.
 */
const getServerInstance = async (
  provider: DataProvider,
  exchange: string,
  market: MarketType,
  kind: 'metadata' | 'websocket',
): Promise<any> => {
  if (provider.type !== 'ccxt-server') {
    throw new Error(`Unsupported provider type for data fetching: ${provider.type}`);
  }
  const { createCCXTServerProvider } = await import('../providers/ccxtServerProvider');
  if (kind === 'metadata') {
    return createCCXTServerProvider(provider).getMetadataInstance(exchange, market, false);
  }
  return streamProvider(provider, exchange, market, createCCXTServerProvider)
    .getWebSocketInstance(exchange, market, false);
};

type ServerProviderImpl = import('../providers/ccxtServerProvider').CCXTServerProviderImpl;

/**
 * Stream providers, one per data provider, exchange and market. Each holds one
 * socket, so the streams of a widget set share a connection instead of opening
 * one each. The server caps a socket at 50 streams; per exchange and market
 * that is far above what a layout opens. Market is part of the key because the
 * server keys a socket's streams by exchange, symbol and type only.
 */
const streamProviders = new Map<string, { signature: string; impl: ServerProviderImpl }>();

const streamProvider = (
  provider: DataProvider,
  exchange: string,
  market: MarketType,
  create: (provider: any) => ServerProviderImpl,
): ServerProviderImpl => {
  const key = `${provider.id}:${exchange}:${market}`;
  const signature = JSON.stringify(provider.config);
  const cached = streamProviders.get(key);
  if (cached?.signature === signature) return cached.impl;
  // The provider was edited (server URL, token): close the old socket.
  if (cached) void cached.impl.disconnectWebSocket();
  const impl = create(provider);
  streamProviders.set(key, { signature, impl });
  return impl;
};

/** Retry delays after a failed subscribe or a fatal stream error, before REST takes over. */
const STREAM_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];
/** While a stream is on the REST fallback, how often to try the socket again. */
const STREAM_RECOVERY_INTERVAL_MS = 60_000;

interface LiveStream {
  stopped: boolean;
  timer?: ReturnType<typeof setTimeout>;
  /** Unsubscribes the acknowledged socket stream. */
  release?: () => void;
}

/**
 * Socket streams by store subscription key. Kept out of the store because they
 * hold callbacks and timers.
 */
const liveStreams = new Map<string, LiveStream>();

const stopLiveStream = (subscriptionKey: string): void => {
  const stream = liveStreams.get(subscriptionKey);
  if (!stream) return;
  liveStreams.delete(subscriptionKey);
  stream.stopped = true;
  clearTimeout(stream.timer);
  stream.release?.();
};

const toCandles = (rows: any[]) =>
  rows.map((c: any[]) => ({
    timestamp: c[0],
    open: c[1],
    high: c[2],
    low: c[3],
    close: c[4],
    volume: c[5],
  }));

/** CCXT balance to the store's ExchangeBalances: non-zero currencies only. */
const toExchangeBalances = (balanceData: any) => {
  const balances = Object.entries(balanceData)
    .filter(([currency, data]: [string, any]) =>
      currency !== 'info' && currency !== 'datetime' && currency !== 'timestamp' &&
      data && typeof data === 'object' && (data.total > 0 || data.free > 0 || data.used > 0)
    )
    .map(([currency, data]: [string, any]) => ({
      currency,
      free: data.free || 0,
      used: data.used || 0,
      total: data.total || 0,
    }));
  return {
    timestamp: balanceData.timestamp || Date.now(),
    balances,
    info: balanceData.info,
  };
};

/**
 * Resolve a central-accounts auth reference for an account so authenticated
 * operations can be forwarded to the server provider's trading block. The
 * browser holds no secrets — only the credential id + access level travel; the
 * server resolves the decrypted keys under the caller's SSO identity. `want`
 * defaults to 'read' (private reads); orders pass 'trade'.
 */
const resolveCredentials = (
  accountId: string,
  want: AccountRef['want'] = 'read',
): AccountRef | null => {
  if (!accountId) return null;
  return { accountId, want };
};

export interface FetchingActions {
  startDataFetching: (subscriptionKey: string) => Promise<void>;
  stopDataFetching: (subscriptionKey: string) => void;
  startWebSocketFetching: (exchange: string, symbol: string, dataType: DataType, provider: DataProvider, timeframe?: Timeframe, market?: MarketType) => Promise<void>;
  startRestFetching: (exchange: string, symbol: string, dataType: DataType, provider: DataProvider, timeframe?: Timeframe, market?: MarketType) => Promise<void>;
  /**
   * Re-start every registered-but-inactive subscription. Used to RECOVER after a
   * transient auth gap: when market-data fetches fire before the SSO token is
   * available (e.g. right after a fresh-login redirect, before bootstrap lands),
   * those first requests 401 and leave the subscription registered with
   * isActive=false. Calling this once the token appears restarts exactly those
   * (startDataFetching early-returns on already-active ones, so it's safe/idempotent).
   */
  restartInactiveSubscriptions: () => Promise<void>;
  fetchBalance: (accountId: string, walletType: WalletType) => Promise<void>;
}

export const createFetchingActions: StateCreator<
  DataProviderStore,
  [['zustand/immer', never]],
  [],
  FetchingActions
> = (set, get) => ({
  // Internal data flow management functions
  startDataFetching: async (subscriptionKey: string): Promise<void> => {
    const subscription = get().activeSubscriptions[subscriptionKey];
    if (!subscription || subscription.isActive) {
      return;
    }

    const { exchange, symbol, dataType, timeframe, market } = subscription.key;
    
    // NEW: Get provider for specific exchange (not just active provider)
    let provider: DataProvider | null = null;
    
    if (subscription.providerId) {
      // Use specific provider if set
      provider = get().providers[subscription.providerId];
    } else {
      // Auto-select optimal provider for this exchange
      provider = get().getProviderForExchange(exchange);
      
      // Save selected provider to subscription
      if (provider) {
        set(state => {
          if (state.activeSubscriptions[subscriptionKey]) {
            state.activeSubscriptions[subscriptionKey].providerId = provider!.id;
          }
        });
      }
    }
    
    if (!provider) {
      console.error(`❌ No suitable provider found for exchange ${exchange} (subscription ${subscriptionKey})`);
      return;
    }

    console.log(`🚀 Starting data fetching for ${subscriptionKey} using ${subscription.method} method`);

    set(state => {
      state.activeSubscriptions[subscriptionKey].isActive = true;
    });

    try {
      // A stream that fell back to REST tries the socket again on restart.
      if (subscription.method === 'websocket' || subscription.isFallback) {
        await get().startWebSocketFetching(exchange, symbol, dataType, provider, timeframe, market);
      } else {
        await get().startRestFetching(exchange, symbol, dataType, provider, timeframe, market);
      }
    } catch (error) {
      console.error(`❌ Failed to start data fetching for ${subscriptionKey}:`, error);
      stopLiveStream(subscriptionKey);
      set(state => {
        state.activeSubscriptions[subscriptionKey].isActive = false;
      });
    }
  },

  stopDataFetching: (subscriptionKey: string) => {
    const subscription = get().activeSubscriptions[subscriptionKey];
    if (!subscription || !subscription.isActive) {
      return;
    }

    console.log(`🛑 Stopping data fetching for ${subscriptionKey}`);

    stopLiveStream(subscriptionKey);

    // Stop WebSocket connection
    if (subscription.wsConnection) {
      subscription.wsConnection.close();
      console.log(`🔌 WebSocket connection closed for ${subscriptionKey}`);
    }

    // Stop REST cycle
    if (subscription.intervalId) {
      clearInterval(subscription.intervalId);
      console.log(`⏰ REST interval cleared for ${subscriptionKey}`);
    }

    set(state => {
      state.activeSubscriptions[subscriptionKey].isActive = false;
      delete state.activeSubscriptions[subscriptionKey].intervalId;
      delete state.activeSubscriptions[subscriptionKey].wsConnection;
    });
  },

  // Recover subscriptions that aren't currently running (e.g. their first fetch
  // 401'd because the SSO token wasn't ready yet). startDataFetching no-ops on
  // already-active subscriptions, so this only revives the stalled ones.
  restartInactiveSubscriptions: async (): Promise<void> => {
    const inactiveKeys = Object.entries(get().activeSubscriptions)
      .filter(([, s]) => s.subscriberCount > 0 && !s.isActive)
      .map(([key]) => key);
    if (inactiveKeys.length === 0) return;
    console.log(`🔁 Restarting ${inactiveKeys.length} inactive subscription(s) after auth became available`);
    for (const key of inactiveKeys) {
      await get().startDataFetching(key);
    }
  },

  // Start WebSocket data fetching via the server provider (CCXT Pro on the server)
  startWebSocketFetching: async (exchange: string, symbol: string, dataType: DataType, provider: DataProvider, timeframe: Timeframe = '1m', market: MarketType = 'spot') => {
    if (provider.type !== 'ccxt-server') {
      console.warn(`⚠️ WebSocket not supported for provider type ${provider.type}`);
      return;
    }

    try {
      // Server-side WebSocket (CCXT Pro) instance via the provider proxy.
      const exchangeInstance = await getServerInstance(provider, exchange, market, 'websocket');

      const subscriptionKey = get().getSubscriptionKey(exchange, symbol, dataType, timeframe, market, provider.id);

      // A restart after a fallback starts on the socket again.
      set(state => {
        const sub = state.activeSubscriptions[subscriptionKey];
        if (sub?.isFallback) {
          sub.method = 'websocket';
          sub.isFallback = false;
        }
      });

      // CCXT Pro supports WebSocket by default for all major exchanges
      console.log(`📡 Starting CCXT Pro WebSocket stream: ${exchange} ${symbol} ${dataType}`);
      
      // Check available methods in CCXT Pro
      console.log(`🔍 CCXT Pro ${exchange} available methods:`, Object.keys(exchangeInstance.has || {}));
      
      // Check WebSocket methods support in CCXT Pro
      let watchMethod: string;
      let hasSupport: boolean;

      switch (dataType) {
        case 'candles':
          watchMethod = 'watchOHLCV';
          hasSupport = !!exchangeInstance.has?.[watchMethod];
          break;
        case 'trades':
          watchMethod = 'watchTrades';
          hasSupport = !!exchangeInstance.has?.[watchMethod];
          break;
        case 'orderbook':
          // Use intelligent method selection for orderbook
          const methodSelection = get().selectOptimalOrderBookMethod(exchange, exchangeInstance);
          watchMethod = methodSelection.selectedMethod;
          hasSupport = methodSelection.selectedMethod !== 'fetchOrderBook'; // all except REST have WebSocket support

          // Save selected method in subscription for UI display
          set(state => {
            if (state.activeSubscriptions[subscriptionKey]) {
              state.activeSubscriptions[subscriptionKey].ccxtMethod = methodSelection.selectedMethod;
            }
          });
          break;
        case 'balance':
          watchMethod = 'watchBalance';
          hasSupport = !!exchangeInstance.has?.[watchMethod];
          break;
        default:
          throw new Error(`Unsupported data type: ${dataType}`);
      }

      console.log(`🔍 CCXT Pro ${exchange} ${watchMethod} support:`, hasSupport);

      if (!hasSupport) {
        console.warn(`⚠️ CCXT Pro ${exchange} does not support ${watchMethod}, falling back to REST`);
        
        // Automatically switch to REST with fallback flag
        set(state => {
          if (state.activeSubscriptions[subscriptionKey]) {
            state.activeSubscriptions[subscriptionKey].method = 'rest';
            state.activeSubscriptions[subscriptionKey].isFallback = true; // IMPORTANT: Mark as fallback
          }
        });
        await get().startRestFetching(exchange, symbol, dataType, provider, timeframe, market);
        return;
      }

      // First load historical data via REST for candles (through the server)
      if (dataType === 'candles') {
        try {
          console.log(`📊 Loading historical candles for ${exchange} ${symbol} ${timeframe} before WebSocket`);
          const restInstance = await getServerInstance(provider, exchange, market, 'metadata');
          // Get optimal limit for WebSocket pre-load
          const optimalLimit = getOHLCVLimit(exchange);
          logExchangeLimits(exchange, optimalLimit, 'ohlcv');
          const historicalCandles = await restInstance.fetchOHLCV(symbol, timeframe, undefined, optimalLimit);
          if (historicalCandles && historicalCandles.length > 0) {
            const formattedCandles = historicalCandles.map((c: any[]) => ({
              timestamp: c[0],
              open: c[1],
              high: c[2],
              low: c[3],
              close: c[4],
              volume: c[5]
            }));
            get().updateCandles(exchange, symbol, formattedCandles, timeframe, market);
            console.log(`✅ Loaded ${formattedCandles.length} historical candles`);
          }
        } catch (error) {
          console.warn(`⚠️ Failed to load historical candles:`, error);
        }
      }

      // Stream over the server socket (#68). The server keeps the exchange
      // stream alive and retries transient errors itself, so only a failed
      // subscribe or a fatal stream error reaches the retry ladder below. It
      // retries 1 s, 2 s, 4 s, then polls REST (isFallback, shown in the UI)
      // and tries the socket again every minute until it is back.
      stopLiveStream(subscriptionKey);
      const stream: LiveStream = { stopped: false };
      liveStreams.set(subscriptionKey, stream);
      let failures = 0;

      const later = (ms: number, fn: () => void) => {
        clearTimeout(stream.timer);
        stream.timer = setTimeout(fn, ms);
      };
      const onFallback = () => !!get().activeSubscriptions[subscriptionKey]?.isFallback;

      const applyStreamData = (data: any) => {
        switch (dataType) {
          case 'candles':
            if (Array.isArray(data) && data.length > 0) {
              get().updateCandles(exchange, symbol, toCandles(data), timeframe, market);
            }
            break;
          case 'trades':
            if (Array.isArray(data) && data.length > 0) {
              get().updateTrades(exchange, symbol, data, market);
            }
            break;
          case 'orderbook':
            if (data) get().updateOrderBook(exchange, symbol, data, market);
            break;
          case 'balance':
            if (data) get().updateBalance(exchange, toExchangeBalances(data), market);
            break;
        }
      };

      const onFailure = (error: unknown) => {
        if (stream.stopped) return;
        stream.release = undefined;
        if (onFallback()) {
          later(STREAM_RECOVERY_INTERVAL_MS, subscribe);
          return;
        }
        if (failures < STREAM_RETRY_DELAYS_MS.length) {
          const delay = STREAM_RETRY_DELAYS_MS[failures++];
          console.warn(`⚠️ Stream ${subscriptionKey} failed, retrying in ${delay}ms:`, error);
          later(delay, subscribe);
          return;
        }
        console.warn(`🔄 Stream ${subscriptionKey} failed ${failures} times, polling REST until it recovers:`, error);
        set(state => {
          const sub = state.activeSubscriptions[subscriptionKey];
          if (sub) {
            sub.method = 'rest';
            sub.isFallback = true;
          }
        });
        get().startRestFetching(exchange, symbol, dataType, provider, timeframe, market).catch(restError => {
          console.error(`❌ REST fallback failed for ${subscriptionKey}:`, restError);
        });
        later(STREAM_RECOVERY_INTERVAL_MS, subscribe);
      };

      const onStreamError = (error: any) => {
        if (stream.stopped) return;
        // Transient: the server already retries with backoff.
        if (!error?.fatal) {
          console.warn(`⚠️ Stream ${subscriptionKey}: ${error?.error ?? error}${error?.retryInMs ? `, server retries in ${error.retryInMs}ms` : ''}`);
          return;
        }
        // Fatal: the server dropped the stream.
        onFailure(new Error(error.error ?? 'Stream stopped by the server'));
      };

      const openStream = (): Promise<string> => {
        const onData = (payload: any) => {
          if (!stream.stopped) applyStreamData(payload?.data);
        };
        switch (dataType) {
          case 'candles':
            return exchangeInstance.watchOHLCV(symbol, timeframe, onData, onStreamError);
          case 'trades':
            return exchangeInstance.watchTrades(symbol, onData, onStreamError);
          case 'orderbook':
            // The server streams watchOrderBook whatever method was selected above.
            return exchangeInstance.watchOrderBook(symbol, undefined, onData, onStreamError);
          case 'balance':
            return exchangeInstance.watchBalance(onData, onStreamError);
          default:
            return Promise.reject(new Error(`Unsupported data type: ${dataType}`));
        }
      };

      async function subscribe(): Promise<void> {
        if (stream.stopped) return;
        try {
          const id = await openStream();
          if (stream.stopped) {
            // Stopped while waiting for the ack.
            void exchangeInstance.unsubscribe(id).catch(() => {});
            return;
          }
          failures = 0;
          stream.release = () => {
            void exchangeInstance.unsubscribe(id).catch((error: unknown) => {
              console.warn(`⚠️ Failed to unsubscribe ${subscriptionKey}:`, error);
            });
          };
          if (onFallback()) {
            // The socket is back: stop polling.
            const sub = get().activeSubscriptions[subscriptionKey];
            if (sub?.intervalId) clearInterval(sub.intervalId);
            set(state => {
              const live = state.activeSubscriptions[subscriptionKey];
              if (live) {
                live.method = 'websocket';
                live.isFallback = false;
                delete live.intervalId;
              }
            });
            console.log(`📡 Stream ${subscriptionKey} recovered, REST polling stopped`);
          }
        } catch (error) {
          onFailure(error);
        }
      }

      void subscribe();

    } catch (error) {
      console.error(`❌ Failed to start WebSocket for ${exchange} ${symbol} ${dataType}:`, error);
      throw error;
    }
  },

  // Start REST data fetching (through the server provider)
  startRestFetching: async (exchange: string, symbol: string, dataType: DataType, provider: DataProvider, timeframe: Timeframe = '1m', market: MarketType = 'spot') => {
    if (provider.type !== 'ccxt-server') {
      console.warn(`⚠️ REST not supported for provider type ${provider.type}`);
      return;
    }

    try {
      const exchangeInstance = await getServerInstance(provider, exchange, market, 'metadata');

      const subscriptionKey = get().getSubscriptionKey(exchange, symbol, dataType, timeframe, market, provider.id);
      const interval = get().dataFetchSettings.restIntervals[dataType];

      console.log(`🔄 Starting REST polling: ${exchange} ${symbol} ${dataType} every ${interval}ms`);

      const fetchData = async () => {
        try {
          const subscription = get().activeSubscriptions[subscriptionKey];
          if (!subscription?.isActive) return;

          switch (dataType) {
            case 'candles':
              // Get optimal limit for REST candles
              const candleLimit = getOHLCVLimit(exchange);
              logExchangeLimits(exchange, candleLimit, 'ohlcv');
              const candles = await exchangeInstance.fetchOHLCV(symbol, timeframe, undefined, candleLimit);
              if (candles && candles.length > 0) {
                const formattedCandles = candles.map((c: any[]) => ({
                  timestamp: c[0],
                  open: c[1],
                  high: c[2],
                  low: c[3],
                  close: c[4],
                  volume: c[5]
                }));
                get().updateCandles(exchange, symbol, formattedCandles, timeframe, market);
              }
              break;
            case 'trades':
              // Get subscription config for aggregate setting
              const subscription = get().activeSubscriptions[subscriptionKey];
              const isAggregated = subscription?.config?.isAggregated ?? true;
              const configLimit = subscription?.config?.tradesLimit;
              
              // Get optimal limit for REST trades, considering config
              const tradeLimit = configLimit ? Math.min(configLimit, getTradesLimit(exchange)) : getTradesLimit(exchange);
              logExchangeLimits(exchange, tradeLimit, 'trades');
              
              // Set fetchTradesMethod based on aggregated parameter
              const fetchTradesMethod = isAggregated 
                ? (exchange === 'binance' ? 'publicGetAggTrades' : undefined) // для binance используем agg, для остальных default
                : 'publicGetTrades'; // для non-aggregated используем publicGetTrades
              
              console.log(`📊 [REST] Using method: ${fetchTradesMethod || 'default'} for ${exchange} trades (aggregated: ${isAggregated})`);
              
              const trades = await exchangeInstance.fetchTrades(symbol, undefined, tradeLimit, 
                fetchTradesMethod ? { fetchTradesMethod } : {}
              );
              if (trades && trades.length > 0) {
                get().updateTrades(exchange, symbol, trades, market);
              }
              break;
            case 'orderbook':
              const orderbook = await exchangeInstance.fetchOrderBook(symbol);
              if (orderbook) {
                get().updateOrderBook(exchange, symbol, orderbook, market);
              }
              break;
            case 'balance':
              // For balance requests, market parameter represents wallet type
              // Cast market to WalletType since balance can use funding, spot, futures, margin
              let walletType = market as WalletType; // spot, futures, margin, funding
              
              // Set defaultType based on wallet type (CCXT best practice)
              if (walletType === 'futures') {
                exchangeInstance.options = exchangeInstance.options || {};
                exchangeInstance.options['defaultType'] = 'future';
              } else if (walletType === 'margin') {
                exchangeInstance.options = exchangeInstance.options || {};
                exchangeInstance.options['defaultType'] = 'margin';
              } else if (walletType === 'spot') {
                exchangeInstance.options = exchangeInstance.options || {};
                exchangeInstance.options['defaultType'] = 'spot';
              }
              
              console.log(`💰 [Balance] Fetching ${walletType} wallet balance for ${exchange} with defaultType: ${exchangeInstance.options?.defaultType}`);
              
              // Use fetchBalance() with type parameter for specific wallet types
              let balanceParams: any = {};
              
              // For funding wallet, use specific parameters
              if (walletType === 'funding') {
                // Different exchanges handle funding differently
                if (exchange.toLowerCase() === 'bybit') {
                  // Bybit: use /v5/asset/balance/all-balance endpoint
                  balanceParams = { type: 'funding' };
                } else if (exchange.toLowerCase() === 'binance') {
                  // Binance: use funding wallet endpoint
                  balanceParams = { type: 'funding' };
                } else if (exchange.toLowerCase() === 'okx') {
                  // OKX: use funding account
                  balanceParams = { type: 'funding' };
                } else {
                  // Generic approach for other exchanges
                  balanceParams = { type: 'funding' };
                }
              }
              
              let balanceData;
              
              // Try to fetch balance with specific wallet type
              try {
                if (walletType === 'funding') {
                  // For funding wallet, try different approaches
                  if (exchange.toLowerCase() === 'bybit') {
                    // Bybit specific: use direct API call
                    try {
                      const allBalanceResponse = await exchangeInstance.privateGetV5AssetBalanceAllBalance();
                      console.log(`💰 [Balance] Got Bybit funding balance:`, allBalanceResponse);
                      
                      balanceData = { info: allBalanceResponse };
                      
                      if (allBalanceResponse?.result?.list) {
                        allBalanceResponse.result.list.forEach((account: any) => {
                          if (account.accountType === 'FUNDING' && account.coin) {
                            account.coin.forEach((coinData: any) => {
                              if (coinData.walletBalance && parseFloat(coinData.walletBalance) > 0) {
                                const currency = coinData.coin;
                                balanceData[currency] = {
                                  free: parseFloat(coinData.walletBalance || '0'),
                                  used: 0,
                                  total: parseFloat(coinData.walletBalance || '0')
                                };
                              }
                            });
                          }
                        });
                      }
                    } catch (bybitError) {
                      console.warn(`⚠️ [Balance] Bybit funding balance failed, trying generic:`, bybitError.message);
                      balanceData = await exchangeInstance.fetchBalance(balanceParams);
                    }
                  } else {
                    // Generic funding balance fetch
                    balanceData = await exchangeInstance.fetchBalance(balanceParams);
                  }
                } else {
                  // Regular trading wallet balance
                  balanceData = await exchangeInstance.fetchBalance();
                }
              } catch (balanceError) {
                console.warn(`⚠️ [Balance] Failed to fetch ${walletType} balance for ${exchange}:`, balanceError.message);
                // Fallback to regular fetchBalance
                balanceData = await exchangeInstance.fetchBalance();
              }
              
              if (balanceData) {
                // Transform CCXT balance format to our format
                const balances = Object.entries(balanceData)
                  .filter(([currency, data]: [string, any]) => 
                    currency !== 'info' && currency !== 'datetime' && currency !== 'timestamp' && 
                    data && typeof data === 'object' && (data.total > 0 || data.free > 0 || data.used > 0)
                  )
                  .map(([currency, data]: [string, any]) => ({
                    currency,
                    free: data.free || 0,
                    used: data.used || 0,
                    total: data.total || 0
                  }));
                  
                const exchangeBalances = {
                  timestamp: balanceData.timestamp || Date.now(),
                  balances,
                  info: balanceData.info
                };
                
                console.log(`💰 [Balance] Received ${walletType} wallet via REST for ${exchange}:`, {
                  currencies: balances.length,
                  totalBalance: balances.reduce((sum, b) => sum + b.total, 0)
                });
                
                get().updateBalance(exchange, exchangeBalances, walletType);
              }
              break;
          }
        } catch (error) {
          console.error(`❌ REST fetch error for ${subscriptionKey}:`, error);
          // On error continue attempts with increased interval
        }
      };

      // First request immediately
      await fetchData();

      // The widget can unmount while that first fetch is in flight, in which
      // case unsubscribe already deleted the subscription. Starting an interval
      // now would orphan it: there would be no subscription left to hang the
      // intervalId on, so nothing could ever clear it.
      if (!get().activeSubscriptions[subscriptionKey]) {
        console.log(`🛑 Subscription ${subscriptionKey} went away during the initial fetch — not starting REST interval`);
        return;
      }

      // Start interval
      const intervalId = setInterval(fetchData, interval) as any;

      let intervalStored = false;
      set(state => {
        if (state.activeSubscriptions[subscriptionKey]) {
          state.activeSubscriptions[subscriptionKey].intervalId = intervalId;
          intervalStored = true;
        }
      });

      // Nothing holds this timer, so stopDataFetching could never reach it.
      if (!intervalStored) {
        clearInterval(intervalId);
        console.log(`🛑 Subscription ${subscriptionKey} disappeared before its REST interval was stored — interval cleared`);
      }

    } catch (error) {
      console.error(`❌ Failed to start REST polling for ${exchange} ${symbol} ${dataType}:`, error);
      throw error;
    }
  },

  fetchBalance: async (accountId: string, walletType: WalletType = 'trading') => {
    // Get account info from userStore
    const { useUserStore } = await import('../userStore');
    const userStore = useUserStore.getState();
    
    // Find account by ID
    let account: any = null;
    for (const user of userStore.users) {
      account = user.accounts.find(acc => acc.id === accountId);
      if (account) break;
    }
    
    if (!account) {
      console.error(`❌ [Balance] Account with ID ${accountId} not found`);
      return;
    }
    
    const exchange = account.exchange;
    
    console.log(`🔄 [Balance] Fetching balance for account ${accountId} (${exchange}:${walletType})`);

    try {
      const provider = get().getProviderForExchange(exchange);

      if (!provider) {
        console.error(`❌ [Balance] No provider found for exchange ${exchange}`);
        return;
      }

      if (provider.type !== 'ccxt-server') {
        console.error(`❌ [Balance] Provider type ${provider.type} not supported for balance fetching`);
        return;
      }

      // Resolve the central-accounts ref (no secrets) and fetch through the
      // server provider — private read, so want='read'.
      const creds = resolveCredentials(accountId, 'read');
      if (!creds) {
        console.warn(`⚠️ [Balance] No credentials available for account ${accountId}`);
        return;
      }

      const { createCCXTServerProvider } = await import('../providers/ccxtServerProvider');
      const serverProvider = createCCXTServerProvider(provider);
      const walletParam = walletType === 'funding' ? 'spot' : walletType;

      console.log(`💰 [Balance] Fetching ${walletType} balance for account ${accountId} (${exchange}) via server`);

      let balanceData = await serverProvider.trading.fetchBalance(creds, exchange, walletParam);

      if (!balanceData) {
        console.warn(`⚠️ [Balance] No balance data received for account ${accountId} (${exchange}:${walletType})`);
        return;
      }
      
      // Transform CCXT balance format to our format
      const balances = Object.entries(balanceData)
        .filter(([currency, data]: [string, any]) => 
          currency !== 'info' && currency !== 'datetime' && currency !== 'timestamp' && 
          data && typeof data === 'object' && (data.total > 0 || data.free > 0 || data.used > 0)
        )
        .map(([currency, data]: [string, any]) => ({
          currency,
          free: data.free || 0,
          used: data.used || 0,
          total: data.total || 0
        }));
        
      const exchangeBalances = {
        timestamp: balanceData.timestamp || Date.now(),
        balances,
        info: balanceData.info
      };
      
      console.log(`✅ [Balance] Fetched balance for account ${accountId} (${exchange}:${walletType}) (currencies: ${balances.length})`);
      
      // Update store
      get().updateBalance(accountId, exchangeBalances, walletType);
      
    } catch (error) {
      console.error(`❌ [Balance] Error fetching balance for account ${accountId}:`, error);
    }
  }
});
