# Data Providers

## Overview

Profitmaker is **backend-required**: all market data and trading go through a
`ccxt-server` provider that talks to the terminal server. There is no browser
CCXT — the `window.ccxt` CDN bundle and the `ccxt-browser` provider were removed
in Stage 2. The client provider implements the `MarketDataProvider` contract
(`@profitmaker/types`); on the server, requests are dispatched through a
pluggable **provider registry** (the built-in `ccxt`, the built-in `demo` in
[demo mode](#demo-provider), or a module-supplied provider). See [architecture.md](./architecture.md#server-provider-registry).

Since 3.17.0 the server also answers [API v2](./api-v2.md): the same providers
behind a registry that picks by capabilities, health and priority, fails over
between them and normalizes every answer to [contract v1](./contracts/README.md)
on the server. Remote services that speak contract v1 plug in as providers, and
so does [Stream](./api-v2.md#stream), a feed of live trades and order books.

## Two provider contracts

The provider contract is **two separate interfaces** that meet across the HTTP
boundary — deliberately not unified, because they are genuinely asymmetric:

| | Client (`@profitmaker/types/providerContract.ts`) | Server (`@profitmaker/types/serverProviderContract.ts`) |
|---|---|---|
| Interfaces | `MarketDataProvider`, `ProviderTrading` | `ServerProviderInstance`, `ServerProviderTrading`, `ServerProviderFactory` |
| Binding | one instance per provider; exchange + auth are **per-call** args | constructed **per request-config** (`create(config)`); exchange/market/keys baked in, methods take a bare `symbol` |
| Return types | normalized domain types (`Candle`/`Trade`/`OrderBook`/`Ticker`) | raw exchange-native payloads (`unknown`), serialized straight through; the client normalizes on receipt |
| Streaming | `watch(params, onData, onError)` → `SubscriptionId` (callback + handle) | `watch(dataType, symbol, timeframe?)` → the next payload as a `Promise`, looped by the host |

They share only the leaf data types and `ExchangeCapabilities`. A module that
supplies a backend implements the **server** factory (`ServerProviderFactory` →
`create(config)` → `ServerProviderInstance`); the **client** always uses the one
built-in `ccxt-server` provider.

## Client provider types

The client data-provider store (`dataProviderStore`) tracks these provider types:

| Type | Class | Description |
|------|-------|-------------|
| `ccxt-server` | `CCXTServerProviderImpl` (`packages/client/src/store/providers/ccxtServerProvider.ts`) | Talks to the terminal server over HTTP + Socket.IO. **The only implemented type.** |
| `marketmaker.cc` | -- | Planned — external data provider |
| `custom-server-with-adapter` | -- | Planned — custom server with adapter interface |

> The `ccxt-browser` type and `CCXTBrowserProviderImpl` were removed in Stage 2.

## The default server provider

A `ccxt-server` provider is created automatically on first load:

```typescript
{
  id: 'primary-server',
  type: 'ccxt-server',
  name: 'Primary Server',
  status: 'connected',
  exchanges: ['*'],    // supports all exchanges
  priority: 1,
  config: {
    // resolved client-side: VITE_SERVER_URL → page origin (prod) → http://localhost:3001
    serverUrl: 'http://localhost:3001',
  },
}
```

The store's `persist` is at version 2 with a `migrate()` that drops any legacy
`ccxt-browser` provider and ensures `primary-server` exists.

**First-run UX.** The terminal is gated by `BackendGate` (around the `/` route):
it health-checks the server and reads its mode (demo or live) from `/health`. If
the server is unreachable or its `/health` cannot be read, it shows
`ConnectionScreen` — inputs for the server URL + access token with a **Test
connection** button — which persists into the `primary-server` config, and it
checks again every 10s, so a server that comes back opens the terminal by
itself. Once connected it renders the terminal and runs a 30s health poll,
showing a non-blocking banner if the backend drops.

**How a request flows:**
1. The client sends an HTTP POST to `<serverUrl>/api/exchange/<method>` (or a
   Socket.IO `subscribe` for streaming).
2. The server resolves a provider via the registry (`registry.resolve(exchange,
   providerId?)`) — the built-in `ccxt` by default.
3. The provider calls the exchange (no CORS issues; CCXT Pro for WebSocket).
4. The response (with a `provider` field naming the source) returns to the client,
   which normalizes and stores it.

For **public** market data (candles, trades, order book, ticker) no credentials
are involved. For **authenticated** calls (balances, trades, orders, positions,
ledger) see [Authenticated calls](#authenticated-calls) below — the browser sends
no keys; the server attaches them.

## Demo provider

`PROFITMAKER_DEMO=1` starts the server on the built-in `demo` provider instead of
`ccxt` (#201). It serves an invented market and paper accounts from
`@profitmaker/demo-exchange`, so the terminal, the tests and the public demo run
without exchange keys, and the built-in providers make no request to a real
exchange. `/health` reports
`demo: true`. Settings: [configuration.md](configuration.md#server).

- **Market.** Every exchange id gets an invented venue with 21 listed symbols:
  spot pairs, USDT perpetuals and two dated BTC futures. Any other well-formed
  linear symbol (`PEPE/USDT`, `PEPE/USDT:USDT`) gets an invented market on
  request; inverse contracts (`BTC/USD:BTC`) are refused as `BadSymbol`.
  Prices, books, trades and candles are pure functions of the seed and the time:
  the same `PROFITMAKER_DEMO_SEED` and `PROFITMAKER_DEMO_NOW` give the same
  answers on every run and every machine.
- **News.** `news.search` and `news.sources` answer with invented headlines that
  link to `example.com`, repeatable like the prices.
- **Signals.** `signals.list` answers with nine invented rules on US tickers,
  repeatable too. The demo market itself has crypto coins only.
- **Paper accounts.** A request with an `accountId` reaches the paper account
  of that central account, whichever of its keys the auth service hands out for
  reading or trading. Inline keys reach an account of their own, one per
  exchange id, API key, secret and passphrase (`password`, when given): any
  non-empty `apiKey` and `secret` work (`demo`/`demo`), and the same values
  reach the same account from every request. The two kinds never share an
  account, even with the same keys. A new account starts with two weeks of invented history: deposits,
  trades, a long BTC and a short ETH perpetual. Market orders fill at once at the
  best price; limit orders that do not cross rest until the invented price
  reaches them, then fill at their price. The price is checked on every whole
  second, so a resting order fills on the same second however often the account
  is read, as long as two reads are at most 7 days apart. A longer gap checks
  only its last 7 days: a crossing earlier in the gap is missed, and the order
  fills only if the price reaches it again within those 7 days. Spot and
  derivatives use separate wallets (`spot`, `funding`, `future`);
  `/transfer` moves funds between them.
- **Collateral.** A contract order that opens or grows a position must leave the
  free collateral of the `future` wallet at zero or more: the margin at the
  symbol's leverage, the fee and unrealized losses all count. A resting order
  locks its margin and fee, a leverage change re-prices that lock, and a resting
  order that no longer fits when the price reaches it is canceled instead of
  filled. An order that only reduces a position always goes through.
- **Streams.** Socket.IO `subscribe` for ticker, order book (100 levels), trades,
  candles and balance. Each stream answers at once, then every 1 s (ticker,
  candles, balance), 0.5 s (trades) or 0.25 s (order book). A trade stream sends
  the last 100 trades, then only new ones; a balance stream sends only changes.
  With a frozen clock the snapshots repeat and the trade stream goes quiet.
- **Mode switch.** The terminal's exchange calls carry the mode its page loaded
  in (`X-Profitmaker-Expect-Mode`, read from `/health`). After a restart in the
  other mode, either way, the server refuses that page's orders, cancels,
  leverage changes and transfers (409) until the page is reloaded. The terminal
  reads the mode of its main server before it opens, and of every other server
  before its first request or stream to it: until the read succeeds, that server
  gets no exchange call and no market-data stream, and each new request reads
  again. So the prices a page shows and the orders it sends belong to one mode.
  The CLI, MCP and scripts send no mode, and the server does not check them. Servers
  before 3.14.0 have no demo mode and ignore the header, so a demo server is
  never rolled back past 3.14.0 ([Demo mode in Docker](docker.md#demo-mode)).
  Their `/health` names no mode, and a page keeps that answer: after such a
  server is upgraded, a page loaded before the upgrade sends no mode until it
  is reloaded.

What the demo does not do:

- It never reaches a real exchange. A live server switched to demo mode can no
  longer see, cancel or close the orders and positions it placed live: cancel or
  close them before the switch, or manage them on the exchange.
- No funding payments, liquidations, expiry settlement or partial fills. A
  losing position stays open and can always be closed, so the `future` wallet
  can go below zero.
- Paper accounts live in memory, so a restart loses them. Past 1000 accounts
  the least recently used one is dropped; it comes back with fresh invented
  history. A request whose account is dropped while it runs refuses the rest of
  its work: the remaining symbols of a leverage batch answer "the paper account
  was reset during this request; repeat the request".
- Ids of orders, trades, ledger entries and transfers count up from the
  server's clock at start, so a restarted server does not repeat them unless
  its clock was set back. With `PROFITMAKER_DEMO_NOW` they start from a fixed
  number instead, so a run repeats exactly, ids included, and a restarted
  server hands out the same ids again.
- A paper account keeps the 500 orders that closed last and its last 500
  trades, ledger entries and transfers; an order that closed earlier answers
  `OrderNotFound`. It holds at most 200 open
  orders (one more is refused as `InvalidOrder`) and uses at most 200 symbols
  (an order or a leverage change on one more is refused as `BadRequest`).
- No trigger orders: an order with stop, take-profit or trailing params is
  refused as `NotSupported`.
- Private streams (`private:subscribe`) are refused; balances still stream
  through `subscribe`.
- The CORS proxy (`POST /api/proxy/request`) answers 403, so a widget that reads
  an outside site through it shows an error.
- AssetFeed Mentions shows invented mentions and sentiment once any key is entered.
  The key is kept in memory and goes nowhere.
- `GET /api/exchange/list` still lists the exchanges ccxt knows. It reads the
  installed ccxt package and makes no request.
- A request with an `accountId` still fetches the stored keys from the auth
  service, so it needs `AUTH_INTERNAL_SECRET` (or, with `EXCHANGE_KEYS_URL`,
  `EXCHANGE_KEYS_SECRET`) and answers 503 without it. The
  demo does not use those keys: the account id names the paper account.
- `InsufficientFunds` and `InvalidOrder` answer HTTP 500 with a generic message,
  as they do on ccxt.
- Modules cannot register providers: `ctx.providers.register()` throws
  `NotSupported`, so the demo provider answers every request and no module
  receives the keys a request carries. `ctx.ccxt.getInstance` is refused too.
  Module code can still make its own network requests.

## Choosing the live data provider

On a server with more than one streaming provider, Data Provider Settings of the
SolidJS terminal shows **Live data provider**:

- **Automatic** (default): the server picks by capabilities, health and
  priority, switches when a provider fails and returns when the better one is back.
- **A named provider**: live data comes from it wherever it has the exchange, the
  market and the data type; the rest stays automatic. If it stops, its widgets
  wait for it and do not switch.

The change applies at once to every open widget. The choice is kept in the
browser and covers live data only: history and REST polling stay automatic.
**Active subscriptions** in the same widget names the provider behind each feed.

## Provider Selection

In the React client, when a widget subscribes to data, the store picks the best
provider:

1. Find all providers that support the requested exchange
2. Sort by priority (lower number = higher priority)
3. Use the first enabled provider

You can control this by:
- Setting provider priority: `updateProviderPriority(providerId, priority)`
- Enabling/disabling providers: `toggleProvider(providerId)`
- Restricting exchanges per provider: set `exchanges` array

## Data Types

| DataType | REST Method | WebSocket Method | Description |
|----------|------------|------------------|-------------|
| `candles` | `fetchOHLCV` | `watchOHLCV` | OHLCV candlestick data |
| `trades` | `fetchTrades` | `watchTrades` | Recent trades feed |
| `orderbook` | `fetchOrderBook` | `watchOrderBook` | Order book depth |
| `ticker` | `fetchTicker` | `watchTicker` | 24h ticker summary |
| `balance` | `fetchBalance` | `watchBalance` | Account balances (authenticated — see below) |

## Authenticated calls

Public market data needs no keys. Private data and trading flow through the
**accountId path** (central accounts) — the browser never holds exchange secrets.

**Store actions** (in `dataActions.ts`) take an `accountId`:

```typescript
fetchBalance / initializeBalanceData(accountId, walletType)
fetchMyTrades(accountId, symbol?, since?, limit?)
fetchOrders(accountId, symbol?, since?, limit?)
fetchOpenOrders(accountId, symbol?)
fetchPositions(accountId, symbols?)
fetchLedger(accountId, code?, since?, limit?)
```

Each action resolves the account (exchange + credential id), builds an
`AccountRef` — `{ accountId, want: 'read' | 'trade' }` — and calls the client
provider's `trading.*` block. These reads pass `want: 'read'`; order placement
and cancellation pass `want: 'trade'`.

**Client provider** (`ccxtServerProvider.ts`, the `trading` object): `authBody()`
turns the `AccountRef` into a request body of `{ config, accountId, want }` that
carries **no secrets** (the inline-credentials path remains supported
transitionally for self-host). It POSTs to `/api/exchange/*`.

**Server** (`routes/exchange.ts`, `resolveAuthedConfig`): when `accountId` is
present it requires an SSO context, fetches the decrypted keys server-side via
`fetchCredentials({ ssoUserId, credentialId, want })`, and merges them into the
CCXT request config **before** calling the provider. Trade endpoints force
`want: 'trade'` (a read-only grant is rejected 403); read endpoints use `'read'`.

### Trading methods

The `ProviderTrading` block (client) / `ServerProviderTrading` (server) exposes:

| Method | Route | Access (`want`) | Notes |
|--------|-------|-----------------|-------|
| `createOrder` | `POST /api/exchange/createOrder` | `trade` | Place an order |
| `cancelOrder` | `POST /api/exchange/cancelOrder` | `trade` | Cancel by id + symbol |
| `fetchBalance` | `POST /api/exchange/fetchBalance` | `read` | Account balances |
| `fetchMyTrades` | `POST /api/exchange/fetchMyTrades` | `read` | Filled trades |
| `fetchOrders` | `POST /api/exchange/fetchOrders` | `read` | All orders |
| `fetchOpenOrders` | `POST /api/exchange/fetchOpenOrders` | `read` | Open orders |
| `fetchPositions` | `POST /api/exchange/fetchPositions` | `read` | Futures positions |
| `fetchLedger` | `POST /api/exchange/fetchLedger` | `read` | Transaction history — deposits, withdrawals, transfers, trades, fees |

Server-side, the trading methods that may be unsupported by an exchange are
guarded by CCXT's `has` flags (e.g. `ex.has?.fetchLedger`) and return `[]` when
the exchange lacks the capability, rather than throwing.

## WebSocket vs REST

The `dataFetchSettings.method` controls the default strategy:

### WebSocket mode (`'websocket'`)

- Real-time streaming via CCXT Pro on the server, pushed to the browser over Socket.IO
- One socket per provider, exchange and market, shared by all its streams
- After a reconnect the client subscribes every stream again
- Requires CCXT Pro support on the exchange
- Falls back to REST if WebSocket unavailable

### REST mode (`'rest'`)

- Polling at configurable intervals
- Works with all exchanges
- Default intervals (configurable per data type):

```typescript
restIntervals: {
  trades: 1000,     // 1 second
  candles: 5000,    // 5 seconds
  orderbook: 500,   // 0.5 seconds
  balance: 30000,   // 30 seconds
  ticker: 600000    // 10 minutes
}
```

### Fallback

If WebSocket is selected but the exchange doesn't support it for a given data type, the system automatically falls back to REST polling.

When a stream fails (the subscribe is refused or times out, or the server reports a fatal stream error), the client retries after 1 s, 2 s and 4 s. Then it polls REST, marks the subscription `isFallback` (shown in the widget settings), and tries the socket again every 60 s. When the socket is back, REST polling stops. Transient errors (`fatal: false`) are retried by the server with backoff and need nothing from the client.

## Subscription System

Subscriptions are deduplicated by key: `{exchange}:{market}:{symbol}:{dataType}:{timeframe}`

```typescript
// Widget subscribes
await subscribe(
  'chart-widget-abc',    // subscriberId (unique per widget instance)
  'binance',             // exchange
  'BTC/USDT',           // symbol
  'candles',            // dataType
  '1h',                 // timeframe (for candles)
  'spot'                // market type
);

// Widget unsubscribes on unmount
unsubscribe('chart-widget-abc', 'binance', 'BTC/USDT', 'candles', '1h', 'spot');
```

Multiple widgets subscribing to the same key share one data stream. The stream is closed only when the last subscriber unsubscribes.

## Data Initialization

Widgets typically need initial data before streaming begins. Use the `initialize*` methods:

```typescript
// Fetch initial candles for a chart
const candles = await initializeChartData('binance', 'BTC/USDT', '1h', 'spot');

// Fetch initial trades
const trades = await initializeTradesData('binance', 'BTC/USDT', 'spot', 50);

// Fetch initial orderbook
const orderbook = await initializeOrderBookData('binance', 'BTC/USDT', 'spot');

// Load more historical candles (infinite scroll)
const older = await loadHistoricalCandles('binance', 'BTC/USDT', '1h', 'spot', beforeTimestamp);
```

## Chart Update Events

The store includes an event system specifically for Chart widgets. When new candles arrive via WebSocket, the store emits events that Night Vision chart instances can listen to:

```typescript
// Register listener
addChartUpdateListener('binance', 'BTC/USDT', '1h', 'spot', listener);

// Remove listener
removeChartUpdateListener('binance', 'BTC/USDT', '1h', 'spot', listener);
```

## CCXT Instance Management

Exchange instances live **on the server**, cached in
`packages/server/src/services/ccxtCache.ts` (used by the built-in `ccxt`
provider):

- Instances are keyed by: `{exchangeId}:{marketType}:{ccxtType}:{sandbox}:{apiKeyPrefix}`
- Cache TTL: 24 hours, cleanup every 10 minutes
- Markets are loaded on first instance creation (`exchange.loadMarkets()`)

## Intelligent Method Selection

For order book fetching, the store includes `selectOptimalOrderBookMethod()` which checks exchange capabilities and selects the best available method (some exchanges support `fetchOrderBook` but not `watchOrderBook`, or have different depth limits).

## Supported Exchanges

CCXT supports 100+ exchanges. Common ones:

binance, bybit, okx, bitget, kucoin, gate, mexc, huobi, kraken, coinbase, bitfinex, bitmex, phemex, deribit, and many more.

The client's `useExchangesList` hook (and the provider discovery path) fetch the
full list from the server: `GET /api/exchange/list` returns `ccxt.exchanges`.
