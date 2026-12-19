import type {
  CCXTServerProvider,
  Candle,
  Trade,
  OrderBook,
  Ticker,
  ExchangeBalances,
  MarketType,
  Timeframe,
} from '../../types/dataProviders';
import type {
  MarketDataProvider,
  ProviderInfo,
  ProviderHealth,
  ExchangeCapabilities,
  ProviderTrading,
  SubscriptionId,
  FetchCandlesParams,
  FetchTradesParams,
  FetchOrderBookParams,
  FetchTickerParams,
  WatchParams,
  CreateOrderParams,
  ProviderCredentials,
  TradeAuth,
  LeverageMarketType,
  LeverageTarget,
  FetchTradesOptions,
  TransferRequest,
} from '@profitmaker/types';
import { isAccountRef } from '@profitmaker/types';
import { io, Socket } from 'socket.io-client';
import { getSsoToken } from '../../services/ssoClient';
import { expectModeHeaders, readServerMode } from '../../services/serverMode';

// Config describing a server-side CCXT instance. Kept here (rather than the
// deleted ccxtProviderUtils) since the server provider is its only consumer.
export interface CCXTInstanceConfig {
  providerId: string;
  userId: string;
  accountId: string;
  exchangeId: string;
  marketType: string;
  ccxtType: 'regular' | 'pro';
  apiKey?: string;
  secret?: string;
  password?: string;
  sandbox?: boolean;
}

const createCCXTInstanceConfig = (
  providerId: string,
  userId: string,
  accountId: string,
  exchangeId: string,
  marketType: string,
  ccxtType: 'regular' | 'pro',
  credentials?: {
    apiKey?: string;
    secret?: string;
    password?: string;
    sandbox?: boolean;
  }
): CCXTInstanceConfig => ({
  providerId,
  userId,
  accountId,
  exchangeId,
  marketType,
  ccxtType,
  ...credentials,
});

interface ServerResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  details?: string;
}

/**
 * A live socket subscription. Stored under the id the SERVER assigned
 * (`${socket.id}:${subscriptionKey}`), because that is the only id the server's
 * `activeSubscriptions` map can resolve on `unsubscribe`. `subscriptionKey` is
 * the local `exchange:symbol:dataType[:timeframe]` form, kept so callers holding
 * either form can unsubscribe.
 */
type StreamDataType = 'ticker' | 'trades' | 'orderbook' | 'ohlcv' | 'balance';

interface SocketSubscription {
  /** Local `exchange:symbol:dataType[:timeframe]` key. Stable across reconnects. */
  subscriptionKey: string;
  /** The `subscribe` payload, replayed after every reconnect. */
  request: {
    exchangeId: string;
    symbol: string;
    dataType: StreamDataType;
    timeframe?: string;
    config: CCXTInstanceConfig;
  };
  onData: (data: any) => void;
  onError: (error: any) => void;
  /**
   * Id the server assigned on the current connection
   * (`${socket.id}:${subscriptionKey}`). A reconnect gets a new socket id, so
   * this changes; callers holding an older id still resolve through the key.
   */
  serverId?: string;
  /** Pending first ack of subscribeWebSocket. */
  ack?: {
    resolve: (id: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };
}

/** Same shape as the server's createSubscriptionKey. */
const streamKey = (exchangeId: string, symbol: string, dataType: string, timeframe?: string): string =>
  [exchangeId, symbol, dataType, ...(timeframe ? [timeframe] : [])].join(':');

export function deriveSocketUrl(serverUrl: string): string {
  try {
    const url = new URL(serverUrl);
    if (url.port) {
      url.port = String(Number(url.port) + 1);
    }
    return url.toString().replace(/\/$/, '');
  } catch {
    return serverUrl.replace(/\/$/, '');
  }
}

/**
 * The one-shot REST `watch*` long-poll is gone (#68, #94): it cost one HTTP
 * round trip per update and dropped to REST for good after any 30 s quiet
 * spell. Streams go through the socket only.
 */
const STREAM_CALLBACK_REQUIRED = (method: string): string =>
  `${method} streams over the socket and needs an onData callback; use fetch* for a one-shot read`;

/**
 * CCXT Server Provider Implementation
 * Взаимодействует с Express сервером для выполнения CCXT операций
 * Основная цель: обход CORS ограничений браузера при работе с биржами
 */
export class CCXTServerProviderImpl implements MarketDataProvider {
  private provider: CCXTServerProvider;
  private baseUrl: string;
  private socketUrl: string;
  private token?: string;
  private timeout: number;
  private socket?: Socket;
  /** In-flight connect, shared by concurrent subscribers. */
  private connecting?: Promise<Socket>;
  /** Keyed by the local `exchange:symbol:dataType[:timeframe]` key. */
  private subscriptions = new Map<string, SocketSubscription>();

  constructor(provider: CCXTServerProvider) {
    this.provider = provider;
    this.baseUrl = provider.config.serverUrl.replace(/\/$/, ''); // Remove trailing slash
    this.socketUrl = (provider.config.socketUrl || deriveSocketUrl(provider.config.serverUrl)).replace(/\/$/, '');
    this.token = provider.config.token;
    this.timeout = provider.config.timeout || 30000;
  }

  /**
   * Live Bearer token for terminal-server calls: the SSO session token (preferred,
   * when an ecosystem user is logged in at terminal.marketmaker.cc) else the static
   * token configured on this provider. Resolved per request — NOT cached in the
   * constructor — so an SSO login that lands after the provider was created still
   * authenticates market-data requests. Mirrors modules/api.ts#resolveServerToken.
   */
  private authToken(): string | undefined {
    return (
      getSsoToken() ||
      this.token ||
      // Self-hosted fallbacks, same order as services/syncBridge.ts#resolveToken:
      // a token saved in this browser, then the build-time VITE_API_TOKEN.
      (typeof localStorage !== 'undefined' ? localStorage.getItem('profitmaker.apiToken') || undefined : undefined) ||
      (import.meta.env.VITE_API_TOKEN as string | undefined)
    );
  }

  get info(): ProviderInfo {
    return {
      id: this.provider.id,
      name: this.provider.name,
      type: this.provider.type,
      exchanges: this.provider.exchanges,
    };
  }

  /**
   * Read the server's mode (demo or live) before this page takes data from it
   * or sends it anything (#201). The page keeps the mode of the first readable
   * /health, so the prices it shows and the orders it sends belong to one mode:
   * a draft formed on paper data cannot leave as a live order after the server
   * restarts live. While /health cannot be read, requests and streams to this
   * server fail, and each new one reads again.
   */
  private async ensureModeRead(): Promise<void> {
    if (await readServerMode(this.baseUrl)) return;
    throw new Error(`Cannot read the mode (demo or live) of ${this.baseUrl}: its /health is not readable`);
  }

  /**
   * Выполняет HTTP запрос к серверу
   */
  private async makeRequest<T = any>(endpoint: string, data: any): Promise<T> {
    await this.ensureModeRead();
    const url = `${this.baseUrl}${endpoint}`;
    
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      // The mode this page loaded in: after a restart in the other mode the
      // server refuses this page's trading (#201).
      ...expectModeHeaders(this.baseUrl),
    };

    const token = this.authToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeout);

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(data),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(`Server error ${response.status}: ${errorData.error || response.statusText}`);
      }

      const result: ServerResponse<T> = await response.json();
      
      if (!result.success) {
        throw new Error(result.error || 'Server request failed');
      }

      return result.data as T;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Request timeout after ${this.timeout}ms`);
      }
      throw error;
    }
  }

  /**
   * Выполняет HTTP запрос через прокси сервера для обхода CORS
   */
  async makeProxyRequest(url: string, method: string = 'GET', headers: Record<string, string> = {}, body?: any): Promise<any> {
    try {
      const response = await this.makeRequest('/api/proxy/request', {
        url,
        method,
        headers,
        body,
        timeout: this.timeout
      });

      return response;
    } catch (error) {
      console.error(`❌ [CCXTServer] Proxy request failed:`, error);
      throw error;
    }
  }

  /**
   * Open the market-data socket, or wait for the existing one to (re)connect.
   *
   * One socket per provider instance. While socket.io reconnects, the existing
   * socket is reused: creating a second one leaked the first, which kept
   * reconnecting with its own handlers.
   */
  private async connectWebSocket(): Promise<Socket> {
    if (this.socket?.connected) return this.socket;
    // No stream before the page has read the server's mode (#201).
    await this.ensureModeRead();
    if (this.socket?.connected) return this.socket;
    if (this.connecting) return this.connecting;

    if (!this.socket) {
      console.log(`🔌 [CCXTServer] Connecting to WebSocket: ${this.socketUrl}`);
      this.socket = io(this.socketUrl, {
        transports: ['websocket'],
        timeout: this.timeout,
      });
      this.attachSocketListeners(this.socket);
    }
    const socket = this.socket;

    this.connecting = new Promise<Socket>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        socket.off('connect', onConnect);
        socket.off('connect_error', onConnectError);
      };
      // Market data is PUBLIC — do NOT authenticate this socket. The server
      // allows public `subscribe`; gating the stream on auth froze the
      // orderbook/chart whenever the SSO token was missing or stale at connect
      // time (an empty/invalid `authenticate` makes the server drop the socket).
      const onConnect = () => { done(); resolve(socket); };
      const onConnectError = (error: unknown) => { done(); reject(error); };
      const timer = setTimeout(() => {
        done();
        reject(new Error('WebSocket connection timeout'));
      }, this.timeout);
      socket.on('connect', onConnect);
      socket.on('connect_error', onConnectError);
    }).finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  /**
   * Socket-level listeners, attached once per socket. Every subscription is
   * routed from here by its key, so nothing has to be re-attached after a
   * reconnect.
   */
  private attachSocketListeners(socket: Socket): void {
    socket.on('connect', () => {
      console.log(`✅ [CCXTServer] WebSocket connected`);
      // A reconnect lands on a new server socket that holds no subscriptions.
      // Replay every acknowledged one; a pending first subscribe was buffered
      // by socket.io or is covered by its ack timeout.
      for (const record of this.subscriptions.values()) {
        if (record.ack) continue;
        record.serverId = undefined;
        socket.emit('subscribe', record.request);
      }
    });

    // Auth events are unused for the public market-data socket. NEVER reject on
    // auth_error here — doing so tears down public market data. (Private data
    // goes through the authenticated REST/accountId path, not this socket.)
    socket.on('auth_error', (error) => {
      console.warn(`⚠️ [CCXTServer] WS auth_error ignored (market data is public):`, error);
    });

    socket.on('connect_error', (error) => {
      console.error(`❌ [CCXTServer] WebSocket connection error:`, error);
    });

    socket.on('disconnect', () => {
      console.log(`🔌 [CCXTServer] WebSocket disconnected`);
    });

    socket.on('data', (data: any) => {
      this.recordForServerId(data?.subscriptionId)?.onData(data);
    });

    socket.on('error', (error: any) => {
      const record = this.recordForServerId(error?.subscriptionId);
      if (!record) return;
      // A fatal error means the server already dropped the stream: forget it,
      // so a reconnect does not replay it and a new subscribe is not refused.
      if (error?.fatal && this.subscriptions.get(record.subscriptionKey) === record) {
        this.subscriptions.delete(record.subscriptionKey);
      }
      record.onError(error);
    });

    socket.on('subscribed', (data: any) => {
      const key = streamKey(data?.exchangeId, data?.symbol, data?.dataType, data?.timeframe);
      const record = this.subscriptions.get(key);
      if (!record) return;
      // COMPAT SHIM, not a default: a server that omits `subscriptionId` gets
      // the local key, which its unsubscribe lookup would miss. Fix the server
      // rather than relying on this branch.
      record.serverId = data.subscriptionId ?? key;
      if (record.ack) {
        clearTimeout(record.ack.timer);
        record.ack.resolve(record.serverId!);
        record.ack = undefined;
      }
    });

    socket.on('subscription_error', (data: any) => {
      const reason = data?.error ?? 'Subscription failed';
      if (data?.exchangeId && data?.symbol && data?.dataType) {
        const record = this.subscriptions.get(streamKey(data.exchangeId, data.symbol, data.dataType, data.timeframe));
        if (record) this.failSubscription(record, reason);
        return;
      }
      // An older server does not say which subscription failed: fail every
      // pending first subscribe, as before.
      for (const record of [...this.subscriptions.values()]) {
        if (record.ack) this.failSubscription(record, reason);
      }
    });
  }

  /**
   * Resolve a server id (`${socket.id}:${key}`, from this or an earlier
   * connection) or a local key to its subscription.
   */
  private recordForServerId(id: unknown): SocketSubscription | undefined {
    if (typeof id !== 'string') return undefined;
    const direct = this.subscriptions.get(id);
    if (direct) return direct;
    const sep = id.indexOf(':');
    return sep < 0 ? undefined : this.subscriptions.get(id.slice(sep + 1));
  }

  /**
   * Drop a subscription the server refused. A pending first subscribe rejects;
   * a refused replay after a reconnect reaches the caller as a fatal error.
   */
  private failSubscription(record: SocketSubscription, reason: string): void {
    if (this.subscriptions.get(record.subscriptionKey) === record) {
      this.subscriptions.delete(record.subscriptionKey);
    }
    if (record.ack) {
      clearTimeout(record.ack.timer);
      record.ack.reject(new Error(reason));
      record.ack = undefined;
      return;
    }
    record.onError({ subscriptionId: record.serverId, error: reason, fatal: true });
  }

  /**
   * Подписывается на WebSocket данные. Resolves with the server-assigned id.
   */
  async subscribeWebSocket(
    exchangeId: string,
    symbol: string,
    dataType: StreamDataType,
    config: CCXTInstanceConfig,
    onData: (data: any) => void,
    onError: (error: any) => void,
    timeframe?: string
  ): Promise<string> {
    const socket = await this.connectWebSocket();
    const subscriptionKey = streamKey(exchangeId, symbol, dataType, timeframe);
    if (this.subscriptions.has(subscriptionKey)) {
      // The server keys streams per socket the same way and would refuse it.
      throw new Error(`Already subscribed to ${subscriptionKey}`);
    }

    const record: SocketSubscription = {
      subscriptionKey,
      request: { exchangeId, symbol, dataType, timeframe, config },
      onData,
      onError,
    };
    this.subscriptions.set(subscriptionKey, record);

    return new Promise<string>((resolve, reject) => {
      // Without this, a server that never acks leaves the promise pending
      // forever. Mirrors makeRequest.
      const timer = setTimeout(
        () => this.failSubscription(record, `Subscription ack timeout after ${this.timeout}ms for ${subscriptionKey}`),
        this.timeout,
      );
      record.ack = { resolve, reject, timer };
      socket.emit('subscribe', record.request);
    });
  }

  /**
   * Отписывается от WebSocket данных.
   *
   * Accepts the server-assigned id (also one from before a reconnect) or the
   * local `exchange:symbol:dataType[:timeframe]` key. A miss here used to
   * silently no-op, leaving the server's watch loop running forever on a live
   * exchange stream.
   */
  async unsubscribeWebSocket(subscriptionIdOrKey: string): Promise<void> {
    const record = this.recordForServerId(subscriptionIdOrKey);
    if (!record) {
      console.warn(`⚠️ [CCXTServer] No subscription registered for ${subscriptionIdOrKey} — nothing to unsubscribe`);
      return;
    }
    this.subscriptions.delete(record.subscriptionKey);
    if (record.ack) {
      clearTimeout(record.ack.timer);
      record.ack.reject(new Error(`Unsubscribed from ${record.subscriptionKey} before the server acknowledged it`));
      record.ack = undefined;
    }

    // Send the id the SERVER assigned on the current connection — anything
    // else misses its activeSubscriptions lookup and leaves the watch loop
    // running. Before the ack it is still predictable from the socket id.
    const subscriptionId = record.serverId ?? `${this.socket?.id}:${record.subscriptionKey}`;
    this.socket?.emit('unsubscribe', { subscriptionId });

    console.log(`📡 [CCXTServer] Unsubscribed from ${subscriptionId}`);
  }

  /**
   * Закрывает WebSocket соединение
   */
  async disconnectWebSocket(): Promise<void> {
    if (this.socket) {
      for (const subscriptionKey of [...this.subscriptions.keys()]) {
        await this.unsubscribeWebSocket(subscriptionKey);
      }

      this.socket.disconnect();
      this.socket = undefined;
      console.log(`🔌 [CCXTServer] WebSocket disconnected`);
    }
  }

  /**
   * Создает конфигурацию для CCXT instance
   */
  private createInstanceConfig(
    userId: string,
    accountId: string,
    exchangeId: string,
    marketType: string,
    ccxtType: 'regular' | 'pro',
    credentials?: {
      apiKey?: string;
      secret?: string;
      password?: string;
      sandbox?: boolean;
    }
  ): CCXTInstanceConfig {
    return createCCXTInstanceConfig(
      this.provider.id,
      userId,
      accountId,
      exchangeId,
      marketType,
      ccxtType,
      credentials
    );
  }

  /**
   * Получает CCXT instance для торговых операций (с API ключами)
   */
  async getTradingInstance(
    userId: string,
    accountId: string,
    exchangeId: string,
    marketType: string,
    ccxtType: 'regular' | 'pro',
    credentials: {
      apiKey: string;
      secret: string;
      password?: string;
      sandbox?: boolean;
    }
  ): Promise<any> {
    const config = this.createInstanceConfig(
      userId,
      accountId,
      exchangeId,
      marketType,
      ccxtType,
      credentials
    );

    // Создаем instance на сервере
    await this.makeRequest('/api/exchange/instance', config);
    
    console.log(`✅ [CCXTServer] Trading instance created for ${exchangeId}`);
    
    // Возвращаем proxy объект для взаимодействия с сервером
    return this.createExchangeProxy(config);
  }

  /**
   * Получает CCXT instance для получения метаданных (без API ключей)
   */
  async getMetadataInstance(
    exchangeId: string,
    marketType: string = 'spot',
    sandbox: boolean = false
  ): Promise<any> {
    const config = this.createInstanceConfig(
      'metadata',
      'public',
      exchangeId,
      marketType,
      'regular', // Для метаданных всегда используем regular
      { sandbox }
    );

    // Создаем instance на сервере
    await this.makeRequest('/api/exchange/instance', config);
    
    console.log(`✅ [CCXTServer] Metadata instance created for ${exchangeId}`);
    
    // Возвращаем proxy объект для взаимодействия с сервером
    return this.createExchangeProxy(config);
  }

  /**
   * Получает CCXT Pro instance для WebSocket подписок (без API ключей)
   */
  async getWebSocketInstance(
    exchangeId: string,
    marketType: string = 'spot',
    sandbox: boolean = false
  ): Promise<any> {
    const config = this.createInstanceConfig(
      'websocket',
      'public',
      exchangeId,
      marketType,
      'pro', // Для WebSocket используем pro
      { sandbox }
    );

    // Создаем instance на сервере
    await this.makeRequest('/api/exchange/instance', config);
    
    console.log(`✅ [CCXTServer] WebSocket instance created for ${exchangeId}`);
    
    // Возвращаем proxy объект для взаимодействия с сервером
    return this.createExchangeProxy(config);
  }

  /**
   * Создает proxy объект для взаимодействия с exchange instance на сервере
   */
  private createExchangeProxy(config: CCXTInstanceConfig): any {
    const self = this;

    return {
      // REST API методы
      async fetchTicker(symbol: string) {
        return self.makeRequest('/api/exchange/fetchTicker', { config, symbol });
      },

      /** Prices, funding and open interest of the derivatives market behind `symbol` (#50). */
      async fetchFuturesStats(symbol: string) {
        return self.makeRequest('/api/exchange/futuresStats', { config, symbol });
      },

      async fetchOrderBook(symbol: string, limit?: number) {
        return self.makeRequest('/api/exchange/fetchOrderBook', { config, symbol, limit });
      },

      async fetchTrades(symbol: string, since?: number, limit?: number, params?: FetchTradesOptions) {
        // params carries the aggregated/raw choice (#85); the server validates it.
        return self.makeRequest('/api/exchange/fetchTrades', { config, symbol, since, limit, ...(params ? { params } : {}) });
      },

      async fetchOHLCV(symbol: string, timeframe: string, since?: number, limit?: number) {
        return self.makeRequest('/api/exchange/fetchOHLCV', {
          config,
          symbol,
          timeframe,
          since,
          limit
        });
      },

      async fetchBalance() {
        return self.makeRequest('/api/exchange/fetchBalance', { config });
      },

      // WebSocket методы - настоящие WebSocket соединения
      async watchTicker(symbol: string, onData?: (data: any) => void, onError?: (error: any) => void): Promise<string> {
        if (!onData) throw new Error(STREAM_CALLBACK_REQUIRED('watchTicker'));

        // Подписываемся на WebSocket поток
        return self.subscribeWebSocket(
          config.exchangeId,
          symbol,
          'ticker',
          config,
          onData,
          onError || console.error
        );
      },

      async watchOrderBook(symbol: string, limit?: number, onData?: (data: any) => void, onError?: (error: any) => void): Promise<string> {
        if (!onData) throw new Error(STREAM_CALLBACK_REQUIRED('watchOrderBook'));

        return self.subscribeWebSocket(
          config.exchangeId,
          symbol,
          'orderbook',
          config,
          onData,
          onError || console.error
        );
      },

      async watchTrades(symbol: string, onData?: (data: any) => void, onError?: (error: any) => void): Promise<string> {
        if (!onData) throw new Error(STREAM_CALLBACK_REQUIRED('watchTrades'));

        return self.subscribeWebSocket(
          config.exchangeId,
          symbol,
          'trades',
          config,
          onData,
          onError || console.error
        );
      },

      async watchOHLCV(symbol: string, timeframe: string, onData?: (data: any) => void, onError?: (error: any) => void): Promise<string> {
        if (!onData) throw new Error(STREAM_CALLBACK_REQUIRED('watchOHLCV'));

        return self.subscribeWebSocket(
          config.exchangeId,
          symbol,
          'ohlcv',
          config,
          onData,
          onError || console.error,
          timeframe
        );
      },

      async watchBalance(onData?: (data: any) => void, onError?: (error: any) => void): Promise<string> {
        if (!onData) throw new Error(STREAM_CALLBACK_REQUIRED('watchBalance'));

        return self.subscribeWebSocket(
          config.exchangeId,
          '', // No symbol for balance
          'balance',
          config,
          onData,
          onError || console.error
        );
      },

      // Управление подписками
      async unsubscribe(subscriptionId: string): Promise<void> {
        return self.unsubscribeWebSocket(subscriptionId);
      },

      async disconnect(): Promise<void> {
        return self.disconnectWebSocket();
      },

      // Получение capabilities
      async getCapabilities() {
        return self.makeRequest('/api/exchange/capabilities', { config });
      },

      // Прямые HTTP запросы для обхода CORS (основная функция server provider)
      async httpRequest(url: string, method: string = 'GET', headers: Record<string, string> = {}, body?: any) {
        return self.makeProxyRequest(url, method, headers, body);
      },

      // Метод для выполнения произвольных запросов к бирже через прокси
      async fetch(url: string, options: any = {}) {
        const { method = 'GET', headers = {}, body } = options;
        return self.makeProxyRequest(url, method, headers, body);
      },

      // Свойства для совместимости с CCXT
      get has() {
        return {
          fetchTicker: true,
          fetchOrderBook: true,
          fetchTrades: true,
          fetchOHLCV: true,
          fetchBalance: config.apiKey ? true : false,
          watchTicker: config.ccxtType === 'pro',
          watchOrderBook: config.ccxtType === 'pro',
          watchTrades: config.ccxtType === 'pro',
          watchOHLCV: config.ccxtType === 'pro',
          watchBalance: config.ccxtType === 'pro' && config.apiKey ? true : false,
        };
      },

      // Метаданные
      id: config.exchangeId,
      name: config.exchangeId,
      sandbox: config.sandbox || false,
    };
  }

  /**
   * Проверяет доступность сервера
   */
  async checkHealth(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      return response.ok;
    } catch (error) {
      console.error(`❌ [CCXTServer] Health check failed:`, error);
      return false;
    }
  }

  // ===========================================================================
  // MarketDataProvider contract
  // ===========================================================================

  async healthCheck(): Promise<ProviderHealth> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!response.ok) {
        return { ok: false, error: `Health endpoint returned ${response.status}` };
      }
      const body = await response.json().catch(() => ({}));
      return {
        ok: body.status === 'ok' || body.status === undefined,
        version: body.version,
        ccxtVersion: body.ccxtVersion,
        socketPort: body.socketPort,
        uptime: body.uptime,
        db: body.db,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  async listExchanges(): Promise<string[]> {
    await this.ensureModeRead();
    const url = `${this.baseUrl}/api/exchange/list`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = this.authToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const response = await fetch(url, { method: 'GET', headers });
    if (!response.ok) {
      throw new Error(`Failed to list exchanges: ${response.status}`);
    }
    const result = await response.json();
    return (result.data ?? result.exchanges ?? []) as string[];
  }

  async getCapabilities(exchange: string, market: MarketType = 'spot'): Promise<ExchangeCapabilities> {
    const instance = await this.getMetadataInstance(exchange, market);
    const caps = await instance.getCapabilities();
    const data = caps?.data ?? caps ?? {};
    return {
      has: data.has ?? {},
      symbols: data.symbols ?? [],
      markets: data.markets ?? [],
      timeframes: Array.isArray(data.timeframes) ? data.timeframes : Object.keys(data.timeframes ?? {}),
      fees: data.fees,
    };
  }

  /** Full market metadata (limits/precision) for a single symbol, or null. */
  async getMarketInfo(exchange: string, symbol: string, market: MarketType = 'spot'): Promise<any> {
    const config = this.createInstanceConfig('metadata', 'public', exchange, market, 'regular', {});
    await this.makeRequest('/api/exchange/instance', config);
    return this.makeRequest('/api/exchange/market', { config, symbol });
  }

  async getSymbols(exchange: string, market: MarketType = 'spot', limit?: number): Promise<string[]> {
    const caps = await this.getCapabilities(exchange, market);
    const symbols = caps.symbols ?? [];
    return limit && limit > 0 ? symbols.slice(0, limit) : symbols;
  }

  async getMarkets(exchange: string): Promise<string[]> {
    const caps = await this.getCapabilities(exchange);
    const has = caps.has ?? {};
    const markets: string[] = [];
    if (has.spot) markets.push('spot');
    if (has.margin) markets.push('margin');
    if (has.swap || has.future) markets.push('futures');
    if (has.option) markets.push('options');
    return markets.length > 0 ? markets : ['spot'];
  }

  async getTimeframes(exchange: string): Promise<Timeframe[]> {
    const caps = await this.getCapabilities(exchange);
    const valid: Timeframe[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M'];
    const set = new Set(caps.timeframes ?? []);
    const result = valid.filter((tf) => set.has(tf));
    return result.length > 0 ? result : ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
  }

  async fetchCandles(params: FetchCandlesParams): Promise<Candle[]> {
    const instance = await this.getMetadataInstance(params.exchange, params.market ?? 'spot');
    const ohlcv = await instance.fetchOHLCV(params.symbol, params.timeframe ?? '1m', params.since, params.limit);
    return (ohlcv ?? []).map((c: any[]) => ({
      timestamp: c[0], open: c[1], high: c[2], low: c[3], close: c[4], volume: c[5],
    }));
  }

  async fetchTrades(params: FetchTradesParams): Promise<Trade[]> {
    const instance = await this.getMetadataInstance(params.exchange, params.market ?? 'spot');
    const trades = await instance.fetchTrades(params.symbol, params.since, params.limit);
    return (trades ?? []) as Trade[];
  }

  async fetchOrderBook(params: FetchOrderBookParams): Promise<OrderBook> {
    const instance = await this.getMetadataInstance(params.exchange, params.market ?? 'spot');
    return (await instance.fetchOrderBook(params.symbol, params.limit)) as OrderBook;
  }

  async fetchTicker(params: FetchTickerParams): Promise<Ticker> {
    const instance = await this.getMetadataInstance(params.exchange, params.market ?? 'spot');
    const t: any = await instance.fetchTicker(params.symbol);
    return {
      symbol: t.symbol,
      timestamp: t.timestamp ?? Date.now(),
      bid: t.bid ?? 0,
      ask: t.ask ?? 0,
      last: t.last,
      close: t.close,
      midPrice: t.bid && t.ask ? (t.bid + t.ask) / 2 : undefined,
    };
  }

  async fetchBalance(_accountId: string, _walletType: string = 'spot'): Promise<ExchangeBalances> {
    // Public providers cannot fetch authenticated balances. Credentials live in
    // the trading block; the store calls provider.trading.fetchBalance instead.
    throw new Error('fetchBalance requires credentials — use provider.trading.fetchBalance');
  }

  async watch(
    params: WatchParams,
    onData: (data: any) => void,
    onError?: (error: any) => void,
  ): Promise<SubscriptionId> {
    const dataTypeMap: Record<string, 'ticker' | 'trades' | 'orderbook' | 'ohlcv' | 'balance'> = {
      candles: 'ohlcv', trades: 'trades', orderbook: 'orderbook', ticker: 'ticker', balance: 'balance',
    };
    const wsType = dataTypeMap[params.dataType];
    const config = this.createInstanceConfig('websocket', 'public', params.exchange, params.market ?? 'spot', 'pro');
    return this.subscribeWebSocket(
      params.exchange,
      params.symbol,
      wsType,
      config,
      onData,
      onError ?? console.error,
      params.timeframe,
    );
  }

  async unsubscribe(subscriptionId: SubscriptionId): Promise<void> {
    return this.unsubscribeWebSocket(subscriptionId);
  }

  async dispose(): Promise<void> {
    return this.disconnectWebSocket();
  }

  /** Build a credentialed server config for a legacy (inline-secrets) operation. */
  private credsConfig(
    creds: ProviderCredentials,
    exchange: string,
    market: string = 'spot',
  ): CCXTInstanceConfig {
    return createCCXTInstanceConfig(
      this.provider.id,
      'trading',
      'account',
      exchange,
      market,
      'regular',
      {
        apiKey: creds.apiKey,
        secret: creds.secret,
        password: creds.password,
        sandbox: creds.sandbox,
      },
    );
  }

  /**
   * Build the auth portion of an authenticated request body. Both paths send a
   * `config` (so the server knows exchangeId/marketType/ccxtType); the central-
   * accounts path adds `accountId` + `want` and carries NO secrets (the server
   * resolves keys via auth under the caller's SSO identity, ignoring any inline
   * credentials), while the legacy path puts inline credentials in the config.
   * Op-specific fields are merged by the caller.
   */
  private authBody(
    auth: TradeAuth,
    exchange: string,
    market: string = 'spot',
  ): Record<string, any> {
    if (isAccountRef(auth)) {
      // No credentials on the config — the server fetches them server-side.
      const config = this.credsConfig({}, exchange, market);
      return { config, accountId: auth.accountId, want: auth.want };
    }
    return { config: this.credsConfig(auth, exchange, market) };
  }

  get trading(): ProviderTrading {
    const self = this;
    return {
      async createOrder(auth: TradeAuth, params: CreateOrderParams) {
        return self.makeRequest('/api/exchange/createOrder', {
          ...self.authBody(auth, params.exchange, params.market ?? 'spot'),
          symbol: params.symbol,
          type: params.type,
          side: params.side,
          amount: params.amount,
          price: params.price,
          params: params.params ?? {},
        });
      },
      async cancelOrder(auth: TradeAuth, exchange: string, orderId: string, symbol: string, market: MarketType = 'spot') {
        return self.makeRequest('/api/exchange/cancelOrder', {
          ...self.authBody(auth, exchange, market),
          orderId,
          symbol,
        });
      },
      async fetchBalance(auth: TradeAuth, exchange: string, walletType: string = 'spot') {
        return self.makeRequest('/api/exchange/fetchBalance', self.authBody(auth, exchange, walletType));
      },
      async fetchMyTrades(auth: TradeAuth, exchange: string, symbol?: string, since?: number, limit?: number) {
        return self.makeRequest('/api/exchange/fetchMyTrades', {
          ...self.authBody(auth, exchange),
          symbol,
          since,
          limit,
        });
      },
      async fetchOrders(auth: TradeAuth, exchange: string, symbol?: string, since?: number, limit?: number) {
        return self.makeRequest('/api/exchange/fetchOrders', {
          ...self.authBody(auth, exchange),
          symbol,
          since,
          limit,
        });
      },
      async fetchOpenOrders(auth: TradeAuth, exchange: string, symbol?: string) {
        return self.makeRequest('/api/exchange/fetchOpenOrders', {
          ...self.authBody(auth, exchange),
          symbol,
        });
      },
      async fetchPositions(auth: TradeAuth, exchange: string, symbols?: string[]) {
        return self.makeRequest('/api/exchange/fetchPositions', {
          ...self.authBody(auth, exchange, 'futures'),
          symbols,
        });
      },
      async fetchLedger(auth: TradeAuth, exchange: string, code?: string, since?: number, limit?: number) {
        return self.makeRequest('/api/exchange/fetchLedger', {
          ...self.authBody(auth, exchange),
          code,
          since,
          limit,
        });
      },
      async leverageMarkets(auth: TradeAuth, exchange: string, marketType?: LeverageMarketType) {
        return self.makeRequest('/api/exchange/leverageMarkets', {
          ...self.authBody(auth, exchange, 'futures'),
          marketType,
        });
      },
      async fetchLeverages(
        auth: TradeAuth,
        exchange: string,
        symbols?: string[],
        _marketType?: LeverageMarketType,
        refresh?: boolean,
      ) {
        return self.makeRequest('/api/exchange/fetchLeverages', {
          ...self.authBody(auth, exchange, 'futures'),
          symbols,
          refresh,
        });
      },
      async setLeverages(
        auth: TradeAuth,
        exchange: string,
        symbols: string[],
        target: LeverageTarget,
        opts?: { marketType?: LeverageMarketType; dryRun?: boolean },
      ) {
        return self.makeRequest('/api/exchange/setLeverages', {
          ...self.authBody(auth, exchange, 'futures'),
          symbols,
          leverage: target,
          dryRun: opts?.dryRun,
        });
      },
      async transferAccounts(exchange: string) {
        // Public metadata: no account, no keys.
        return self.makeRequest('/api/exchange/transferAccounts', { config: self.credsConfig({}, exchange) });
      },
      async transferBalances(auth: TradeAuth, exchange: string, account: string) {
        return self.makeRequest('/api/exchange/transferBalances', { ...self.authBody(auth, exchange), account });
      },
      async transfer(auth: TradeAuth, exchange: string, request: TransferRequest) {
        return self.makeRequest('/api/exchange/transfer', { ...self.authBody(auth, exchange), ...request });
      },
    };
  }
}

export const createCCXTServerProvider = (provider: CCXTServerProvider): CCXTServerProviderImpl => {
  return new CCXTServerProviderImpl(provider);
};
